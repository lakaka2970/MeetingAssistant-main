# v1.0.4 二次优化 · 开发过程记录

> 依据：[UPGRADE_GUIDE_2026-12.zh-CN.md](UPGRADE_GUIDE_2026-12.zh-CN.md)（方案）
> 分支：`feat/v1.0.4-in-app-update`　基线：`8084b86`
> 撰写：2026-12-23
>
> 本文记的是**过程**：每个功能节点做了什么、怎么验证的、哪些结论有实测、哪些还只是断言。
> 与方案的差异汇总在方案文档末尾的「实施记录」一节；本文按时间与提交顺序展开。

---

## 0. 验收口径（每个节点都跑）

| 命令 | 期望 | 说明 |
| --- | --- | --- |
| `npm run typecheck` | 两个 tsconfig 均无输出 | `tsconfig.node.json` + `tsconfig.web.json` |
| `npm test` | 全绿（基线 1299 → 本轮 1378） | 只跑 vitest；Python 用例另见下一条 |
| `npm run build` | `built in …` | `electron-vite build` |
| `npm run latency:local` | `LATENCY_OK`，TTFT p95 ≤ 50 ms | 离线 mock，量的是「我们自己的开销」，不是服务商 |
| `npm run test:python` | 11 项 OK | **本机需 `MC_PYTHON=python`**，原因见 §5 的坑 |

**基线快照**：动手前 `npm test` 为 92 文件 / 1299 用例全绿，工作区干净。

---

## 1. M0 · Windows ASR 端到端脚本

**问题**：方案附录 B 第 1、3、7 条都依赖「云端单句 e2e」这个数字，而它**从未测过**。现有的
`tools/latency-asr-local.sh` 是 Linux 专用（PipeWire 监听 + `~/.config` + sandbox 预检），Windows 跑不了。
没有基线，P0-2（长连接）的 A/B 与第 9 章（本地 ASR 路线）都无法判断。

**做法**：`tools/latency-asr-win.mjs` + `npm run latency:asr:win`。

- 直接驱动 `out/main/asrWorker.js`，从 worker 的 `segment` 消息读 `speechEndTs` / `inferStartTs` /
  `inferEndTs`，**不解析日志行**——日志格式一改就静默失准，而这种脚本最怕的就是「安静地量错」。
- 后端选择：`--backend` > 环境变量 > 本机 `settings.json`。云端只认 `MC_RT_KEY`（存盘的是密文，脚本不解密）。
- 缺口**不隐藏**：没有任何片段时退出码非 0；有 pass 没出片段时退出码 2 并打印缺了几次。

**验证**：`test/latencyAsrWin.spec.ts` 起一个说同一套协议、固定 400 ms 延迟的本地 WS 服务，断言
①报告的 e2e 与该延迟相符 ②`infer` 与 `e2e` 在流式路径上相等（流式把 `inferStartTs` 定为 `speechEndTs`，
服务端自己断句）③无片段时 `ASR_E2E_FAIL`。

**未完成**：本机没有 Key，**云端基线数字仍未取得**。脚本按设计回答
`ASR_E2E_FAIL: cloud streaming ASR needs a plaintext key`。这是「测不了」，不是「不测」。

---

## 2. KB-1 · 知识库分档注入

**问题**：同一个检索里备答门槛 0.55、文档门槛 0.2；注入量与置信度无关（弱相关也吃满 2000 字未缓存
prefill，直接加在首字上）；措辞固定写「以资料为准」，等于要求模型把噪声当事实念。

**做法**：

1. `shared/ragTiers.ts`（纯逻辑）：`planRagTier` 三档 + `questionOverlap`。
2. `RagService.retrieve` 保留**融合前**的原始 cosine（`hits[].cosine`），新增 `tier`。
3. `formatRagContext(lines, conflicts, {wording, budgetChars})`；`buildAnswerMessages` 按 `wording` 分叉。
4. `electron/main.ts` 透传 tier；`none` 档**不返回 hit**，web 兜底才可能触发。
5. 设置项 `rag.tieredInjection`（默认开）+ 知识库 tab 的回退开关。

**过程中的两次修正（都是自查发现的）**：

- **`questionOverlap` 不能用 `questionSimilarity`。** 后者是 Jaccard，召回块 600–2000 字会被长度摊薄到
  接近 0，测不出「这段在讲我问的事」。改成「问题被资料覆盖的比例」，并写了具体用例钉住。
- **弱相关不能只是「少注入」，还得「改措辞」。** 最初只改了字符预算，测试里断言 `advisory` 时不出现
  「以此为准」直接红了——这正是这个改动存在的意义，于是把 `ask` 三分支与 `formatQaBlock` 的
  「资料是事实依据」一起降级。
- **闲聊/自由问答与截屏问答也要跟着降级。** 它们各自建 prompt，不走面试那条分支。补了
  `test/ragTiersPrompt.spec.ts`（free 模式 4 例）与 `test/ragExamTier` → 实为 `test/examRagTier.spec.ts`（4 例）。

**验证**：`test/ragTiers.spec.ts`（15）、`test/ragTierRetrieve.spec.ts`（6，含「`none` 档不返回 KB 块」）、
`test/ragTiersPrompt.spec.ts`（9）、`test/examRagTier.spec.ts`（4）；`npm run latency:local` 仍
`LATENCY_OK`（首字 p50 1 ms，说明这层没有把任何东西加到首字上）。

**阈值**：`tStrong = 0.70`、`tWeak = 0.35`、`tLexical = 0.30`。`tStrong` **没有沿用方案的 0.55**——
0.55 是「备答可以直接念」的门槛，而方案自己记录的实测反例（易播项目用了哪几个线程池 ⇄
进程可以创建多少线程 = cosine 0.614）正好卡在 0.55 与 0.70 之间；按 0.55 会让这条反例继续以
「以资料为准」注入，也就是 KB-1 存在的理由没有被修掉。以 0.614 为锚点把 strong 抬到 0.70。

同样按实测改掉的两处：

- `questionOverlap` 从「逐 bigram 覆盖率」改成「最长连续匹配段（≥3 字）」。原口径在同一条反例上
  对一段普通线程池段落测出 **0.78**，单靠词法就能把 strong 拉上来。
- 弱档遇到「第一行就超过预算」时，原来 `break` 出空块。空块 + `tier=weak` 会让调用方以为
  「检索到了」，从而**不**触发 web 兜底，用户两样都拿不到。改为：一条都没放下时截断，否则行为不变。

**未校准**：`npm run kb:eval` 在本机跑不了（`rag.kbIndex` 为空），所以 0.35 / 0.30 仍无实测支撑；
日志已按方案输出 `[rag] tier=… cos=… lex=… kb=… dense=…` 供观察。

---

## 3. P0-1 · 投机作答默认开

**问题**：本机 `settings.json` 里已有 `speculativeAsk: false`，而合并是「raw 覆盖 default」——
只改默认值对已有用户**不生效**；无条件翻成 `true` 又会覆盖用户显式关闭的选择。

**做法**：默认改 `true` + 一次性标记 `llm.speculativeAskMigrated`。

- 读盘时无标记 = 旧版本写的，采纳新默认并打标记；有标记 = 用户的选择，永不改动。
- **启动时写回**：`loadFromDisk` 报告 `defaultsMigrated`，构造函数立即 `save()`。不写回的话每次启动都会重迁移。
- **保存即视为显式选择**：`applyPatch` 里只要有 `speculativeAsk` 就顺手打标记。方案只说「之后尊重用户选择」，
  没说「选择」从哪算起；不这么做，用户关掉后重启一次就会被迁移回 true。

**验证**：`test/settingsSpeculative.spec.ts` 分两层——纯 merge 5 例，**启动级 3 例**（真读写临时
settings.json：迁移一次并写回标记、重启后尊重显式关闭、已带标记的文件不动）。

**配套**：`shared/specAskStats.ts` 计数（fired / replaced / retract rate），渲染层每分钟推给主进程，
出现在诊断报告 `Speculative ask:` 一行。计数只推聚合数，不含题面。

**未完成**：方案要求「真实会议跑 3 场」统计撤销率与重复计费增量——**没做**，那需要真人会议。
代码侧能做的都做了：数据已经有了，结论要等你跑完会议再看。

---

## 4. P1-1 · 术语表 → ASR 注入

**问题**：全仓库 0 处热词/术语表。识别引擎本身接受领域词表且**零额外延迟**，这是唯一不花时间换准确率的手段。

**做法**：

- `shared/glossary.ts`：`buildGlossary`（KB 别名/场景 > 向量库 > 手写；同源按频次）、
  `contextMessages`（≤5 条 × ≤400 字，**不切断术语**）、`inputContextFor`、`isLocalEndpoint`。
- `electron/asr/glossarySources.ts`：`collectGlossary` / `extractAsciiTerms`。本机 `kbIndex` 为空，
  所以向量库是唯一自动来源——只认 autoKb 的实现会「看起来实现了，实际什么都没做」。
- `aliyunRealtimeEngine.ts` 抽出纯函数 `buildRunTaskPayload`，两道护栏在此：
  `input.context` 只发 `fun-asr`；`parameters.hotwords` 只发 localhost sidecar。被丢弃时**打一行日志**。
- worker / asrHost / engine 契约透传；`tools/funasr_stream_server.py` 解析并传给
  `generate(hotwords=…)`（stream 模式忽略），服务端再截一次 15 个。
- 主进程 `buildGlossary()` 在**每次 ASR 启动时**构建一次，不按句构建；`asr.glossary` 变化触发引擎重建
  （否则开关看起来是死的）。

**过程中的修正**：

- `inputContextFor` 最初把整份词表塞进一条 2000 字消息 —— 服务端单条上限是 400 字，会被拒。改成按
  `\n` 拆回多条、每条 ≤400 且最多 5 条，并补了「多消息」用例。
- 测试替身最初写的是「任意 ws:// 都应该收到 context」，但本机端点按设计走 `hotwords`，
  于是把 fun-asr 的 context 分支改成对 `buildRunTaskPayload` 直接断言（并保留 wss:// 形状的断言）。

**验证**：`test/glossary.spec.ts`（18）、`test/asrGlossarySources.spec.ts`（8）、
`test/aliyunGlossary.spec.ts`（4，走真实 WS server 收帧核对）、`test/test_funasr_hotwords.py`（3，Python）。

**未完成**：真实录音的转写对比、词表 5/10/15/30 的拐点、子业务空间是否接受 `input.context`——都需要
真 Key 与 funasr 环境，本机都没有。护栏与「不发未知参数」是可测的部分，已测。

---

## 5. 明确没做的，及原因

| 项 | 为什么不做 |
| --- | --- |
| **P1-2 本地拼音纠错** | 仓库里**没有任何拼音依赖**。方案自己要求「新增依赖必须给包体对比」；在拿到体积数字前引入，是拿「误改」红线赌一个来路不明的包。宁可不做。 |
| **P2 异步 LLM 纠错** | 依赖 P1-2 的候选检测，随 P1-2 推迟。 |
| **P0-2 长连接** | 只留方案。改它得先有 M0 的云端基线，否则可能把已修好的 872–882 ms 退回去。 |
| **LOCAL 本机优化** | 按方案留在 `D:\Work\MeetingAssistant-local-tuning\`（仓库外），本轮未动。 |

---

## 6. 踩到的坑（复现时看这里）

1. **`npm run test:python` 在本机默认使用 `py -3` = Python 3.8**，而仓库里 `tools/funasr_device.py`
   早就用了 `list[str]` 注解 → `TypeError: 'type' object is not subscriptable`，4 个导入错误。
   这是**既有问题**，不是本轮引入；本轮新增的 Python 也刻意避开了 3.9+ 语法。
   绕过：`MC_PYTHON=python npm run test:python`（本机 python 为 3.13）。
2. **Python 脚本里写 `split('\n')` 时别用 heredoc 生成补丁**——反斜杠被吃掉，会在 TS 里写出一行
   断开的字符串字面量（esbuild 报 `Unterminated string literal`）。用 Edit 工具或 `split('\\n')` 两处都对。
3. **WS 测试替身必须回 `task-finished`**，否则 `close()` 会等满 `FINISH_TIMEOUT_MS = 5000`，
   测试表现为「超时」而不是「断言失败」，很容易误导。
4. **流式路径上 `infer ≡ e2e`**：`inferStartTs` 被设为 `speechEndTs`（服务端自己断句）。
   想拆「引擎耗时 vs 排队」只在本地音频分段路径上成立，别在流式上断言 overhead > 0。

---

## 7. 提交切分

按功能节点切，每个提交都能独立通过上述验收：

1. `M0` 测量工具（`tools/latency-asr-win.mjs` + 测试 + `package.json`）
2. `KB-1` 由 `shared/ragTiers.ts` 起，连带 service / prompt / exam / main / settings / UI / 测试
3. `P0-1` 由 `shared/specAskStats.ts` + settings 迁移起，连带 diagnostics / App / i18n / 测试
4. `P1-1` 由 `shared/glossary.ts` + `electron/asr/glossarySources.ts` 起，连带引擎 / worker / sidecar / 设置 / 测试
5. `docs` 方案的状态更新、实施记录、本文件与发行说明

> 共享文件（`shared/protocol.ts`、`electron/settings.ts`、`electron/main.ts`、`src/i18n.tsx`）里
> 各功能的 hunk 是**逐 hunk** 暂存的；只暂存部分 hunk 时 `tsc` 会红，所以每个中间提交的验收以
> 「该提交自身的文件集合可编译」为准，最终以 HEAD 的全量验收为准。

---

## 8. 独立审查发现并修复的问题

实现完成后，把整份 diff 交给一个独立审查代理（只读，未参与实现）对照方案的红线逐条检查。
以下问题**在提交前已修复**，每条都先补了会失败的测试：

| # | 问题 | 为什么严重 | 修法 |
| --- | --- | --- | --- |
| 1 | `rag.tieredInjection` **从没传进 `RagService`** | 服务端读 `!== false`，缺字段 = 永远开。设置里那个「回退开关」是死的，而发行说明承诺了它 | 补进 main 的 `getSettings` 闭包；并加一条**从 main.ts 源码里读闭包**的测试 |
| 2 | tier 边界没覆盖方案自己的反例 | 0.614 落在 0.55 之上 → `strong`，KB-1 存在的理由没修掉 | `tStrong` 抬到 0.70；测试改用真实 0.614 而非编造的 0.48 |
| 3 | `questionOverlap` 太松 | 通用 bigram 就能到 0.78，单靠词法把 `strong` 拉上来 | 改为最长连续匹配段（≥3 字） |
| 4 | 弱档遇到长块返回**空块** | 空块 + `weak` 让 web 兜底被判定「已有资料」而不触发，用户两样都拿不到 | 一条都没放下时截断；有多条时行为不变 |
| 5 | 截屏问答把备答跟 recall 一起丢了 | `ragBlock` 里混着【知识库问答】，tier 说 none 就整块丢，备答有自己的严格门槛 | 按标记拆开，备答永远保留 |
| 6 | 手写术语到不了本地引擎 | UI 宣传「手写补充」，本地引擎只看 `hotwords`，15 个槽全被自动抽取占满 | 为手写术语预留槽位（最多 1/3） |
| 7 | 抽取器把英文停用词当热词 | 方案 §6.6 明写「词表过大反降准确率」 | 加小停用词表；标识符（含下划线/驼峰/数字）不受影响 |
| 8 | 已存 `true` 的旧配置不写迁移标记 | 每次启动重复迁移；将来再改默认会悄悄动到它 | 标记按「是否已存在」判定，而非「值是否变化」 |
| 9 | ASR 首次启动时术语表为空 | `startAsr()` 早于 `rag.ensureReady()`，store 未加载就返回 `[]` | `recordsForGlossary` 按需同步读索引文件 |
| 10 | `input.context` 可能超「每轮 400 字符」 | 方案写着每轮 user+assistant 合计 ≤400，5×400 会触发 `task-failed` | 默认只装 **一条** 400 字消息；参数化便于日后按真实规则调整 |

**没有采纳的两条**（记录理由，避免下次重复讨论）：

- **把 `RagHitView` 扩上 `cosine`。** 审查建议同步 wire 类型。但 tier 只在主进程内部计算，
  `cosine` 不需要过 IPC；扩类型等于把一个内部量变成跨进程契约，反而增加维护面。
- **给 `planTier` 的日志加采样/开关。** 每题一行是方案 §3.4-6 明确要求，用于校准观察。

**仍存在的已知取舍**：审查指出「升级后提前作答会先按默认打开一次，以前手动关过的用户需要再关一次」——
这是方案设计（无法区分「没选过」与「选了关」），已在发行说明的「已知问题」里写明。

---

## 9. 验收结果（最终 HEAD）

| 项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（两个 tsconfig） |
| `npm test` | **107 文件 / 1434 用例全绿**（基线 1299） |
| `npm run build` | 通过 |
| `npm run latency:local` | `LATENCY_OK`（首字 p50 1 ms，p95 ≤ 50 ms 预算） |
| `MC_PYTHON=python npm run test:python` | 11 项 OK |
| 分阶段 | M0 / KB-1 / P0-1 / P1-1 / P0-2 每个都单独通过 typecheck + 全量测试 |


---

## 10. M4 · P0-2 流式长连接开关（默认不动）

方案 §5 的结论是「改成服务端断句有可能把已修好的 872–882 ms 退回去，因此默认关闭，只做开关 + A/B」。
本轮实现的是**开关**与两道安全护栏，**没有**改默认值，也**没有**跑 A/B（需要 `MC_RT_KEY`）：

- `electron/asr/streamPolicy.ts`：`closesSessionOnVadSegment(mode)`，把「VAD 的 segment 事件是否关闭
  会话」变成可单测的纯函数；worker 的 `persistent` 分支据此跳过 `closeStream`。
- `electron/asr/streamClock.ts`：把 `StreamClock`、`recordPushedAudio`、`captureWallAt` 从 worker 抽成
  纯模块，并给锚点加了 **60 秒窗口**。这是方案 §5.4-2 点名的隐患：每句重连时会话只有几秒，锚点数
  有界；长连接下会无限增长（2 小时 = 72 000 个锚点，且查找是线性扫描）。有测试钉住「2 小时 100 ms
  帧后锚点数 ≤ 602 且能解析刚结束的句子」。
- `run-task`：**仅** `streamMode === 'persistent'` 时追加 `max_sentence_silence: 800`、`heartbeat: true`、
  `multi_threshold_mode_enabled: true`。`per-utterance` 的帧与改前逐字节一致（测试断言 exact object）。
- 设置项 `asr.streamMode` 默认 `per-utterance`，非法值（含大小写不同的 `PERSISTENT`）回落到默认；
  UI 在 设置 → 语音识别 →「流式会话方式」；改动触发 ASR 引擎重建。

**A/B 工具已就绪**：`tools/latency-asr-win.mjs` 新增 `--stream-mode per-utterance|persistent`
（缺省取本机 settings 的 `asr.streamMode`，再缺省 `per-utterance`），写入 worker init 并记录在输出
JSON 的 `streamMode` 字段。测试用本地 mock 抓 run-task 帧，确认两种模式的参数形状都正确（`persistent`
带 `max_sentence_silence`/`heartbeat`/`multi_threshold_mode_enabled`，`per-utterance` 不带）。

```
MC_RT_URL=… MC_RT_KEY=… node tools/latency-asr-win.mjs --passes 5 --stream-mode per-utterance --out ab/per.json
MC_RT_URL=… MC_RT_KEY=… node tools/latency-asr-win.mjs --passes 5 --stream-mode persistent   --out ab/persistent.json
```

**未做的部分（必须等实测）**：

- 上面的 5 连播 A/B 还没有真实 Key 可跑。
- 判据：只有 persistent 的 e2e 明显更好、且没有把句子切碎，才改默认值。否则保持现状。


---

## 11. M3 · P1-2 本地拼音纠错（默认关闭）

方案要求先用 dry-run 观察、真实录音误改率为 0 才允许开启，所以本轮交付的是**机制 + 开关**，默认 `off`。

- `shared/asrCorrect.ts`：`correctTranscript(text, glossary, opts?)`。只比较 2–6 字纯 CJK 窗口的无声调
  拼音；完全同音或（词表项 ≥3 字且拼音串编辑距离 ≤1）才改写。跳过：候选本身是词表项、同音歧义（两个
  词表项同音）、数字相邻、行内/围栏代码与 URL。**ASCII 永远不改**，因此正确英文术语不会被改。
  `withinOneEdit` 单独导出并测试。
- `electron/asr/correctionRunner.ts`：`runLocalCorrection(text, mode, terms)` 返回 `{ text, logs }`，
  把 `off` / `dry-run`（只记录） / `on`（改写）三种行为做成可单测的纯函数；worker 只负责把 logs 打到
  console 并采用返回的 text。
- worker：四处 post 之前调用（流式 partial、流式 sentence、本地 partial、本地 segment）。`off` 或术语表
  为空时早退，调用成本为 0。
- 设置项 `asr.localCorrection`（`off` | `dry-run` | `on`，默认 `off`，非法值回落 `off`）；UI 在
  设置 → 语音识别 →「本地术语纠错」；改值触发 ASR 引擎重建。
- **新增依赖与体积对比**（方案硬性要求）：`pinyin-pro@3.29.5`（MIT，无传递依赖），unpacked 950 KB
  （`dist` 942 KB：CJS 320 KB + ESM 621 KB + `types` 87 KB），相对 `OPTIMIZATION_PLAN` §0 的优化后
  `app.asar` 52.3 MB 约 +1.8%。这是本轮唯一新增运行时依赖。备选方案（未做）：改为 devDependency，
  让 electron-vite 把它打进 `out/main/asrWorker.js`，可省掉 node_modules 里同时打包 CJS+ESM 两份。
- **未做验收**：真实录音 dry-run 观察（误改率必须 0 才允许把默认从 `off` 提到 `on`）。`dry-run` 日志
  格式已固定为 `[asr-correct] (dry-run) "非极大值移植"→"非极大值抑制"`，可直接统计误改率。
- 已知限制：纯拉丁词表项（Redis / Kafka）无法用拼音比较，本项不处理——它们由 P1-1 的 ASR 热词负责。


---

## 12. M5 · P2 异步 LLM 纠错（默认关闭）

- `shared/transcript.ts`：`TranscriptSegment.rawText?`；`SegmentOrigin`；
  `recordSegmentOrigin`（追加后记录 worker segment → bubble，合并与新建都取最后一个气泡）；
  `applySegmentRevision`（在映射气泡里做首次出现替换 `before`→`after`，保留 `rawText`，找不到返回
  null → 调用方静默跳过）；`revertSegmentRevision`（一键还原）。
  测试 `test/transcriptRevision.spec.ts` 覆盖合并场景（两段合并后对第二段做 revised）、未知 id /
  找不到 before / 不改别的气泡 / 多次修订保留最早原文 / 还原。
- `shared/asrCorrect.ts`：`looksTechnical(text, glossary)` —— 只对看起来像术语/专名的行发起 LLM 调用
  （Latin token、词表项原样出现、或 P1-2 的拼音同音候选），复用 P1-2 的候选检测，控制额外计费。
- `electron/llm/prompts.ts`：`buildCorrectMessages(text, recent)` 独立的小提示词（只输出纠正后的一
  行，不扩写不解释，附带最近 6 句上下文）。
- `electron/main.ts`：`llmCorrectLine`（`chatOnce` + `temperature: 0` + 小 `maxTokens` 按行长 64–400
  + 4 s 超时；失败/超时静默 null；输出异常长（> max(200, 4×行长)）视为解释而非纠错直接丢弃）；IPC
  `IPC.llmCorrect` 暴露同一函数。`asr.onEvent` 的 `segment` 分支在 `publishAsr` 前 `void` 异步触发，
  **不 await**；`recentSegmentLines` 保留最近 6 句作上下文。
- `src/App.tsx`：按会话维护 `segOriginsRef`（`sessionId → Map<workerSegId, SegmentOrigin>`，避免跨会话
  bubble id 冲突）；处理 `segment-revised`；`revertSegment`；`TranscriptPanel` / `TranscriptRail` 显示
  「已纠错 + 还原」。设置 `llm.asyncCorrection` 默认 `off`，UI 在 设置 → 通用。
- **验收**：`npm run latency:local` 仍 `LATENCY_OK`（纠错走主进程异步，不在答案链路上）；
  合并替换 / 找不到 before 静默跳过均有单测。
- **未做**：真实会议的误改观察与额外计费统计（默认关闭的原因）。
