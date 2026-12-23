# MeetingAssistant 升级开发指导（2026-12）

> 状态：**M0 / M1 / M2 / M5 已实施；M3（P1-2）与 M4（P0-2）已实现但默认不改**（2026-12-23）。完成项：`tools/latency-asr-win.mjs`（M0）、KB-1 分档注入 + P0-1 迁移（M1）、P1-1 术语表（M2）、P1-2 本地拼音纠错（M3，默认 `off`）、P0-2 长连接开关（M4，默认仍是 `per-utterance`）、P2 异步 LLM 纠错（M5，默认 `off`）。
> 待实施/待测：P0-2 的 A/B（需真实 Key 与 5 连播实测）、P1-2 的真实录音 dry-run 观察（误改率 0 才开 `on`）、P2 的真实误改观察（先开开关观察，再决定默认）、LOCAL 本机优化（仓库外）。
> 实施时与本文的偏差记录在文末「实施记录」一节。
> 基线：`feat/v1.0.4-in-app-update` @ `8084b86`，工作区干净
> 撰写：2026-12-23
> 数字来源：仓库内实测记录（`docs/dev/OPTIMIZATION_PLAN.zh-CN.md`、`.workbuddy/memory/`）与本机配置快照。
> **凡是本文标「待测」的，都不是结论，必须先测再定默认值。**
> 动手前先读下一节「目标与权衡」——它决定冲突时谁赢。

---

## 目标与权衡（先读这一节）

### 本次开发要解决什么

| 编号 | 目标 | 判据 | 当前已知 |
| --- | --- | --- | --- |
| **G1** | **降低「对方说完 → 我看到答案」的延迟**（主目标） | 持续答场景「句子关闭 → 首个 delta」的 p50 / p95 | 已知可省：1100 ms 防抖（P0-1）。**待测**：每句 WS 握手（P0-2）、RAG 块的 prefill 代价（KB-1） |
| **G2** | **降低技术术语的转写错别字** | 同一段录音的术语错字数下降；**误改率必须为 0** | 现状全仓库 0 处纠错机制；零延迟手段优先（P1-1 / P1-2） |
| **G3** | **部分命中知识库时，回答更贴合提问** | 弱相关资料不再被当成事实；弱相关时 prefill 更少 | 现状文档召回门槛 0.2，远松于备答的 0.55 |
| **G4** | **拿到本机可复现的性能基线** | 有 Windows ASR e2e 脚本 + 云端基线数字 | 现状：云端单句 e2e **从未测过** |
| **G5** | 本机底层优化（**不进 git**） | 网络层收益最大；embedding / 渲染次之 | 本机 ASR 在云端，本地算力可调点只有两个 |

**明确不做的事（非目标）**

- 不为了「本地」而本地：本机无 CUDA，本地 ASR 只能 CPU，延迟是代价（见第 9 章）。
- 不为了纠错牺牲出字：任何纠错都不得阻塞首字。
- 不把与机器无关的缺陷长期留在仓库外（维护债）。
- 不把「待测」的推断写成结论。

### 冲突时的优先级（谁赢）

1. **不挡出字** —— 红线，任何方案不得违反。
2. **不误改、不念错** —— 红线：错字可以接受；把对的改错、把噪声当事实念出来，不可接受。
3. **延迟**（主目标）。
4. **准确率**。
5. **成本** —— 可控波动可接受，但默认值变更前必须实测增量。
6. **隐私** —— 架构选择，按设置切换；当前是云端 ASR，切换必须显式。

### 六条权衡轴

| # | 轴 | 冲突 | 我们的取向 | 红线 / 判据 |
| --- | --- | --- | --- | --- |
| 1 | **延迟 ↔ 准确率** | 纠错与资料注入都要花时间 | 优先零延迟手段（ASR 层热词、本地拼音纠错、分档注入）；有延迟的手段（LLM 纠错）做成异步、绝不阻塞 | 任何手段不得增加首字延迟 |
| 2 | **延迟 ↔ 成本** | 投机作答省 ~1.1 s，但猜错要多付一次废弃调用 | 先实测撤销率与计费增量，再决定是否默认开；保留一键关 | 已有两道保护：撤销预算 2 次、已上屏不撤销 |
| 3 | **准确率 ↔ 误改风险** | 纠错改错比错字更糟 | 保守优先（宁可少改）；dry-run 先行 | 真实录音误改率必须为 0 才允许开默认 |
| 4 | **召回量 ↔ 首字** | RAG 块是**未缓存** prefill，直接加在首字上 | 按置信度分档缩放注入量（2000 / 600 / 0），不固定吃满 | 弱相关不得使用「以资料为准」的措辞 |
| 5 | **隐私 ↔ 延迟与成本** | 本地 ASR 音频不出本机，但本机只能 CPU | 架构选择而非优化项：先量化延迟代价再决定；两条路线共用同一份词表 | 切换必须显式，且保留回退 |
| 6 | **通用 ↔ 机器相关** | 修在仓库 vs 留在本地目录 | 机器无关的缺陷验证后上游；机器相关常量留本地 | 长期放仓库外 = 维护债 |

### 贯穿全程的两条纪律

- **先测量，再改默认值。** 本文档里所有标「待测」的数字都不是结论；M0 就是为了先拿基线。每次 A/B 只改一个变量。
- **前缀缓存安全。** 每题变化的内容一律进 fast context（最后一条 user 消息），绝不进 stable prefix —— 宁可少塞资料，也不破坏缓存命中。

### 怎么用这一节

改动前先回答三个问题：**它落在哪条权衡轴上？是否触碰红线？默认值变更有没有 A/B 数字？** 三个问题答不上来，就先补测量。

---

## 0. 本机基线：先看清哪些优化在这台机器上有收益

本节来自本机 `%APPDATA%/MeetingAssistant/settings.json`（已脱敏）与代码常量。**换机器必须重新采集这一节**，否则会照着无效的方向改。

| 项 | 本机实际值 | 对方案的影响 |
| --- | --- | --- |
| **GPU** | **AMD Radeon 780M 核显**（无 NVIDIA 独显，共享显存） | `torch.cuda.is_available() = false` → 本地 FunASR **必然 CPU 推理**；Whisper 的 DML 收益不可类推 RTX 5070 Ti 的实测 |
| **CPU** | AMD Ryzen 7 8845HS，8 核 16 线程 | 整句 CPU 解码（`OPTIMIZATION_PLAN` §8：600–1900 ms，负载敏感）大概率落在区间上沿 |
| **内存** | 31.3 GB，空闲 13.8 GB | 够跑单个本地模型（Nano ~1.7 GB / paraformer ~880 MB + torch 运行时） |
| ASR 后端 | `asr.backend = "cloud-realtime"`，`model = "fun-asr-realtime"`（阿里云） | 识别在云端。**在当前配置下，本地 ASR 的线程/GPU/内存优化收益为 0**（路线评估见第 9 章） |
| 本地模型目录 | `modelsDir = D:\MeetingAssistant\models`，其下只有 `Xenova`（embedding） | 没有 Whisper / FunASR 权重 |
| FunASR conda 环境 | `C:\ProgramData\miniconda3\envs\funasr` **不存在** | sidecar 这条路本机未启用 |
| 音频采集 | `audio.captureBackend = "webaudio"`，`systemLoopback` 未配置 | 采集跑在**渲染进程**里；渲染卡顿会直接影响采集 |
| RAG | `enabled = true`、`model = bge-m3`、`topK = 3`、`minScore = 0.2`、**`kbIndex = ""`** | 只有向量通道；**预切分知识库的词法通道没绑**，autoKb 产物（`bm25_meta.json` / `991_index.jsonl`）在本机不存在 |
| 向量库 | `rag/index.json` 19.6 MB | 加载/解析/搜索成本在主进程 |
| LLM | `deepseek-flash`，`answerRichness = detailed` | 首字主要取决于链路与 provider |
| `llm.speculativeAsk` | **已持久化为 `false`** | 改默认值对这台机器**不生效**，必须做迁移（P0-1） |

代码侧与本机相关的常量：

| 常量 | 位置 | 值 |
| --- | --- | --- |
| `MAX_RAG_CONTEXT_CHARS` | `electron/llm/prompts.ts:261` | 2000 |
| `GATE_TIMEOUT_MS` | `shared/questionGate.ts:30` | 1200 |
| `SPEC_REPLACE_WINDOW_MS` / `SPEC_MAX_RETRACTS` | `shared/speculativeAsk.ts:32,42` | 1100 / 2 |
| `SPEC_DEBOUNCE_MS` / `SPEC_REUSE_WAIT_MS` | `electron/main.ts:2933-2934` | 300 / 400 |
| 持续答防抖 | `src/App.tsx:697` | 固定 1100 ms |
| `QA_DIRECT_MIN_COSINE` / `_LEXICAL` / `_NO_OVERLAP_COSINE` | `electron/rag/qaSelect.ts:19,20,30` | 0.55 / 0.62 / 0.80 |
| `PARTIAL_INTERVAL_MS`（worker） | `electron/asr/worker.ts:82` | 1400（**仅 local 后端启用**） |
| `RING_MS` / `STREAM_IDLE_CLOSE_MS` | `electron/asr/worker.ts:93,95` | 300 / 10000 |
| `DECODER_THREADS` | `electron/asr/engine.ts:112` | 6（写死；本机未用 Whisper） |
| sidecar 推理线程 | `tools/funasr_stream_server.py:58` | `ThreadPoolExecutor(max_workers=1)`（本机未启用） |

**结论（本机）**：算力可调点只有两个 —— bge-m3 embedding（独立进程、CPU）与渲染进程；其余大头在网络与 provider。**本地 ASR 在这台机器上只能 CPU 推理，属于架构/隐私选择而非性能优化项，见第 9 章。**

---

## 1. 通用约束（每项任务都必须满足）

1. **不许挡出字。** 任何纠错、任何检索增强都不得阻塞「句子关闭 → 首个 delta」。这条优先于准确率。
2. **前缀缓存安全。** 每题变化的内容（召回、转录、术语、纠错结果）**一律进 fast context（最后一条 user 消息）**，绝不能进 stable prefix。参见 `electron/llm/prompts.ts:609-610` 的既有约束与 free 模式的教训（把 RAG 塞进 system 导致 `cache_hit` 恒 0）。
3. **纯逻辑放 `shared/`**，不 import electron/fs/network，可单测；`electron/` 与 `src/` 只做编排。
4. **验证口径**（每步都要过）：
   - `npm run typecheck`
   - `npm test`（当前 1299 项）
   - `npm run build`
   - 延迟改动：`npm run latency:local`（离线 mock，门禁 TTFT p95 ≤ 50 ms）
   - provider 首字：`npm run latency:llm`（Key 只经使用者自己的 shell）
   - ASR 改动：**必须**跑真实音频 e2e（`npm run latency:asr` / `npm run smoke:asr:realtime`），不得用分析代替实测
5. **涉及计费与隐私的默认值变更**必须显式记录，并保留一键回退开关。
6. **不得为了本机数字改仓库里的通用常量**；机器相关项走第 10 章（仓库外）。
7. **归属规则**：**机器无关的工具与脚本进仓库**（与 `tools/latency-asr-local.sh` 并列）；**机器相关的覆盖配置与测得数字留在 `local-tuning/`**。

---

## 2. 任务总表

| ID | 任务 | 预期收益 | 主要触及 | 风险 | 依赖 |
| --- | --- | --- | --- | --- | --- |
| KB-1 | 知识库分档注入 | 弱相关时省 prefill、降低噪声误导 | `shared/ragTiers.ts`(新)、`rag/service.ts`、`llm/prompts.ts`、`main.ts` | 档位判错会漏注入 | 无 |
| P0-1 | 投机作答默认开 | **≈ −1100 ms**（持续答） | `electron/settings.ts`、`src/App.tsx` | 残句重复计费 | 无 |
| P0-2 | 云端流式改长连接 | 每句省一次握手 + task-started 往返（**待测**） | `asr/worker.ts`、`asr/contract.ts`、`asr/aliyunRealtimeEngine.ts` | 可能把已修好的 872 ms 退回去 | 无 |
| P1-1 | 术语表 → ASR 注入 | 技术术语错别字，**0 额外延迟** | `shared/glossary.ts`(新)、`asr/contract.ts`、`asrHost.ts`、`aliyunRealtimeEngine.ts`、`tools/funasr_stream_server.py` | 未知参数致 task-failed；词表过大反降准确率 | 词表来源（见 6.3） |
| P1-2 | 本地拼音纠错兜底 | 同音术语错字，**0 ms、不联网** | `shared/asrCorrect.ts`(新)、`asr/worker.ts` | **误改比错字更糟** | P1-1 的词表 |
| P2 | 异步 LLM 纠错 | 覆盖面最广 | `main.ts`、`shared/protocol.ts`、`src/App.tsx` | 屏幕文字跳变；合并导致替换错位 | P1-2 的候选检测 |
| LOCAL-ASR | 本地识别路线评估 + 专属优化 | 隐私 / 成本 / 离线；**延迟是代价** | 见第 9 章 | 本机只能 CPU，与降延迟冲突 | 需先有 Windows ASR e2e 基线 |
| LOCAL | 本机底层优化（仓库外） | 网络层最大；embedding/渲染次之 | `D:\Work\MeetingAssistant-local-tuning\`(新) | 长期维护债 | 先测量 |

---

## 3. KB-1 知识库分档注入

### 3.1 现状

检索出口 `electron/rag/service.ts:451-522`：

- `qa`（备答）：`selectQaHits` 双门槛 —— 词法重叠 ≥0.15 时 cosine ≥0.55；无重叠时 cosine ≥0.80；或词法 ≥0.62（`electron/rag/qaSelect.ts:19-32`）。**管得很严**。
- `hits`（文档召回）：dense 走 `minScore = s.minScore`（默认 **0.2**，`service.ts:493`），KB 词法通道（`this.kb.search`，`service.ts:460`）**完全没有分数门槛**，两者 RRF 合并后取 `topK`（本机 3）。**管得很松**。
- `facts`：`minScore = max(0.35, s.minScore)`、topK 4（`service.ts:502-504`）。

注入侧 `electron/llm/prompts.ts:611-636`：`qaBlock` / `ragBlock` / `webBlock` / 一致性提醒拼成 `knowledgeBlock`，全部进最后一条 user 消息（fast context）。`formatRagContext`（`:426-443`）按顺序截断到 `MAX_RAG_CONTEXT_CHARS = 2000`。

主进程 `electron/main.ts:3234-3259`：`ragContext = r.hits.map(...)`；只有「无 hit 且问题够长」时才起 web 兜底。

### 3.2 问题

1. **同一个检索里，备答门槛 0.55、文档门槛 0.2。** 「不命中」时也会带低分资料进提示词。
2. **注入量与置信度无关**：弱相关也吃满 2000 字符 ≈ 1500–2500 token 的**未缓存** prefill，直接加在首字上。
3. **措辞强度固定**：`prompts.ts:631` 一律写「项目、代码、数字以资料为准」，弱相关时等于要求模型把噪声当事实。
4. **RRF 合并后的分数不是 cosine**（`service.ts:127-140` 注释已说明两者不同量纲），**不能拿合并分判档**，必须保留原始 cosine / 词法分。

> 已记录的实测反例（`qaSelect.ts:22-30`）：「易播项目用了哪几个线程池」⇄「进程可以创建多少线程」cosine 0.614、词法 0.036 —— 主题相邻但问题不同。

### 3.3 设计

新增 `shared/ragTiers.ts`（纯逻辑）：

```ts
export type RagTier = 'strong' | 'weak' | 'none';
export interface TierInput {
  /** dense cosine of the best hit; undefined when only the lexical channel answered */
  topCosine?: number;
  /** bigram overlap between the question and the best hit */
  topLexical: number;
  hitCount: number;
}
export interface TierPlan {
  tier: RagTier;
  /** char budget for this tier */
  budgetChars: number;
  /** which wording the prompt must use */
  wording: 'authoritative' | 'advisory' | 'none';
}
export function planRagTier(i: TierInput, o?: TierOptions): TierPlan;
```

初值（**必须用 `npm run kb:eval` 校准后再定**）：

| 档 | 判据 | 注入量 | 措辞 |
| --- | --- | --- | --- |
| `strong` | topCosine ≥ **0.55**（与 `QA_DIRECT_MIN_COSINE` 对齐）**或** topLexical ≥ 0.30 | 2000（现状） | 现状：「项目、代码、数字以资料为准」 |
| `weak` | **0.35** ≤ topCosine < 0.55 | **600**（新常量 `MAX_RAG_CONTEXT_WEAK_CHARS`） | 新增：「以下资料可能相关，仅在确实对得上时采用，不要当成事实依据」 |
| `none` | topCosine < 0.35 且 topLexical < 0.30 | 0（不注入） | 不注入 |

补充规则：

- `qa` 命中**不受分档影响**（它有独立严格门槛）；但 `qa` + `weak` 文档同时存在时，`prompts.ts:627` 那句「资料是事实依据」必须降级为 advisory。
- `none` 档才允许起 web 兜底（现状是「无 hit」，改为「无注入」）。
- `conflicts`（口径未定）只在 `strong` 档保留完整警告；`weak` 档只列出处，不强制「两个口径都说」。

### 3.4 改动点

1. **`shared/ragTiers.ts`**（新）+ `test/ragTiers.spec.ts`：纯函数，覆盖三档边界、无 cosine（仅词法通道）时的降级、qa+weak 组合。
2. **`electron/rag/service.ts`**：`RetrieveResult.hits` 增加原始分数字段（`cosine?` / `lexical?`），或直接返回 `tier`；**注意 wire format `RagHitView`（`shared/protocol.ts`）要同步**，且 `toHitView`（`service.ts:91-101`）的取整规则保持不变。
3. **`electron/llm/prompts.ts`**：`formatRagContext(lines, conflicts, tier)`；`buildAnswerMessages` 的 `ask` 三分支（`:624-634`）按 `wording` 分叉；新增 `MAX_RAG_CONTEXT_WEAK_CHARS`。
4. **`electron/main.ts:3234-3259`**：按 `tier` 决定是否注入、注入多少、是否允许起 web。
5. **设置项** `rag.tieredInjection`（默认 on，可关）；阈值先 hardcode，验证后再决定是否暴露到设置。
6. **日志**：每题打印档位与原始分数（`[rag] tier=weak cos=0.41 lex=0.08`），用于观察与校准。

### 3.5 验收

- `npm run kb:eval`（`tools/kb-eval.ts`）：三档的命中率与回答质量对比；弱相关问题的「资料被当成事实」是否消失。
- `npm run latency:llm`：同一批问题，有/无 `ragContext` 的首字差（**这是「知识库到底加多少延迟」的唯一可信数字**）。
- 回归：`test/llm.spec.ts`、`test/promptLayers.spec.ts` 的 fixture 因措辞变化需重钉。

### 3.6 风险与回退

- 档位判错 → 该用资料时没用（漏注入）。缓解：阈值可配 + 日志观察一周再定默认。
- 回退：`rag.tieredInjection = false` 时行为与今天完全一致（`planRagTier` 恒返回 `strong`/2000/authoritative）。

---

## 4. P0-1 投机作答默认打开（≈ −1100 ms）

### 4.1 现状

- `electron/settings.ts:95`：`speculativeAsk: false`（默认关）。
- `electron/settings.ts:291`：`mergeWithDefaults` 用 `{ ...defaults.llm, ...raw.llm }`。
- `electron/settings.ts:763`：渲染层视图 `speculativeAsk: !!d.llm.speculativeAsk`。
- `src/App.tsx:637-703`：连续答主流程；`:642` 调 `planAsk`；`:651-671` fire/replace；`:694-697` 非投机路径固定等 1100 ms。
- `shared/speculativeAsk.ts`：`planAsk`（`:113`）、`isContinuation`（`:91`）、`SPEC_REPLACE_WINDOW_MS=1100`（`:32`）、`SPEC_MAX_RETRACTS=2`（`:42`）、已上屏不撤销（`markStreamed`）。

### 4.2 必须处理的坑

**本机 `settings.json` 里已经存着 `speculativeAsk: false`**，而合并是「raw 覆盖 default」——只改默认值对这台机器**不生效**。但也不能无脑把 `false` 翻成 `true`：那会覆盖用户显式关闭的选择。

### 4.3 改动点

1. **`electron/settings.ts`**
   - 默认值改 `true`。
   - **新增一次性迁移标记** `llm.speculativeAskMigrated?: boolean`：
     - 读到配置里**没有**该标记（= 旧版本写入）时，把 `speculativeAsk` 置为 `true` 并写回，同时写入标记；
     - 之后完全尊重用户显式选择（`true`/`false` 都保留）。
   - `mergeWithDefaults` 与视图层（`:763`）都要走这个标记。
   - 单测：① 旧配置（无标记 + false）→ 迁移为 true；② 有标记 + false → 保持 false；③ 新装（无 raw）→ true。
2. **`src/App.tsx`**
   - `:667-669` 已有 `[spec-ask] fired/replaced` 日志，**补撤销计数与命中率**到延迟 HUD / 诊断（`electron/diagnostics.ts`），否则无法评估重复计费。
   - 保持 `speculativeAsk=false` 时代码路径与今天完全一致（`planAsk` 提前返回，`speculativeAsk.ts:124`）。
3. **设置项文案**：从「提前作答（实验）」改为正式描述，并写明可能多一次调用。

### 4.4 验收

- 单测全绿；`npm run typecheck`。
- **真实会议跑 3 场**，统计：`fired` / `replaced` 次数、撤销率、重复计费增量。增量可接受才保留默认开。

### 4.5 风险与回退

- 残句导致重复计费（被 abort 的请求上游仍可能计费）。已有两道保护：撤销预算 2 次、已上屏不撤销。
- 回退：设置项一键关，行为回到今天。

---

## 5. P0-2 云端流式改长连接（收益待测，默认不动）

### 5.1 现状

- `electron/asr/worker.ts:287-321` `handleStreamingPcm`：本地 VAD 关闭（`segment` 事件）→ `closeStream(ch)`；下一次 `speech-start` → `ensureStream(ch)`。
- `ensureStream`（`:217-274`）：新建 WS → 发 `run-task` → 等 `task-started` → 才把缓冲帧发出去（`:267-270` flush 前滚，`RING_MS=300`）。
- `closeStream`（`:276-285`）：`session.close()` → `finish-task`（`aliyunRealtimeEngine.ts:176-203`，`FINISH_TIMEOUT_MS=5000`）。
- `aliyunRealtimeEngine.ts:95-113` 的 `run-task` 只发 `format` / `sample_rate` / `language_hints`。
- 空闲回收：`STREAM_IDLE_CLOSE_MS = 10_000`（`:95`、`:324-331`）。

**即：每句话都要一次 TLS 握手 + `run-task`/`task-started` 往返，且首段音频在 started 前只能缓冲。**

### 5.2 关键风险（务必先读）

「本地 VAD 关闭即 finalize」正是 `docs/dev/OPTIMIZATION_PLAN.zh-CN.md` §8 把 e2e 从 ~1850 ms 压到 **872–882 ms** 的关键（服务端按 600 ms 块解码，自己断句慢）。**改成服务端断句有可能把这段收益退回去。** 因此本项默认关闭，只做开关 + A/B。

### 5.3 可用参数（来源：阿里云百炼 Fun-ASR-Realtime 客户端事件文档）

| 参数 | 位置 | 说明 |
| --- | --- | --- |
| `max_sentence_silence` | `parameters` | VAD 断句静音阈值（ms），fun-asr 默认 **1300**，范围 200–6000；paraformer-realtime-v2 默认 800 |
| `heartbeat` | `parameters` | 持续送静音时保持连接（默认 false） |
| `multi_threshold_mode_enabled` | `parameters` | 防止 VAD 把长句切碎 |

> 本地 sidecar（`ws://127.0.0.1`）**不认这些参数**，它用自己的 `SILENCE_FLUSH_MS = 700`（`tools/funasr_stream_server.py:48`）+ 本地 VAD finalize。

### 5.4 改动点

1. **`electron/asr/contract.ts`**：`WorkerInit` 增加 `streamMode?: 'per-utterance' | 'persistent'`（缺省 = 现状）。
2. **`electron/asr/worker.ts`**：`persistent` 分支在 VAD 关闭时**不** `closeStream`，持续 `push`；空闲回收仍用 `STREAM_IDLE_CLOSE_MS`；`clocks`/锚点逻辑（`:111-125`）要复核（长会话下锚点数组会持续增长，需要加窗口或定期重置）。
3. **`electron/asr/aliyunRealtimeEngine.ts`**：`run-task` 的 `parameters` 增加 `max_sentence_silence` / `heartbeat` / `multi_threshold_mode_enabled`（仅在 `streamMode === 'persistent'` 时发）。
4. **`electron/asrHost.ts`**：`AsrHostOptions` 同步透传。
5. **设置项** `asr.streamMode`（默认 `per-utterance`）。

### 5.5 验收（必须实测）

- `npm run latency:asr` / `npm run smoke:asr:realtime`：5 连播真实录音，对比两种模式的 e2e 与转写正确性。
- **判据**：只有 persistent 的 e2e 明显更好、且没有把句子切碎，才改默认值；否则保持现状并把开关留在设置里。

### 5.6 回退

开关切回 `per-utterance` 即恢复现状。

---

## 6. P1-1 术语表 → ASR 注入（0 额外延迟）

### 6.1 现状

- **全仓库 0 处热词/术语表/纠错**（`hotword` / `vocabulary` / `纠错` / `术语表` 均无命中）。
- `electron/asr/aliyunRealtimeEngine.ts:95-113`：`run-task` 只发 `format` / `sample_rate` / `language_hints`，`input: {}`。
- `tools/funasr_stream_server.py:369-372`：sidecar 的 `run-task` **只读 `payload.model`**；`_infer_oneshot`（`:148`）的 `generate()` 不带 `hotwords`。

### 6.2 可用能力

| 引擎 | 能力 | 约束 |
| --- | --- | --- |
| 阿里云 `fun-asr-realtime` | `input.context`：`role=user` / `type=input_text` 可传**领域词表** | `input_text` 与 `text` 各最多 5 条；每轮 user+assistant 文本合计 **≤400 字符**；**仅 fun-asr-realtime 支持** |
| 阿里云 `fun-asr-realtime` | `parameters.vocabulary_id`（预编译热词表） | 需先调创建热词表接口；**仅主业务空间**，子业务空间不支持 |
| 阿里云 `paraformer-realtime-v2` | `vocabulary_id` | **不支持 `input.context`** |
| 本地 `Fun-ASR-Nano-2512` | `generate(hotwords=[...])` | 建议 5–15 个，过多会干扰常规词 |
| 本地 `paraformer-zh-streaming` | **无** | 热词是 SeACo-Paraformer 的能力，流式档不支持 |

### 6.3 词表来源（注意本机现实）

`electron/rag/autoKb.ts` 已有的产物：

- `bm25_meta.json` 的 `aliases`（`:238` 落盘；`kbRetrieval.ts:193` 读取）。
- `991_index.jsonl` 每个 chunk 的 `scenarios`（`:208`：`asciiTerms(section)` + LLM keywords，上限 16）。
- `asciiTerms()`（`autoKb.ts:97`）是可复用的 ASCII 术语提取器。

**但本机 `rag.kbIndex = ""`，这两个文件不存在**，只有 `rag/index.json`（`RagRecord`：`text` / `ref` / `metadata` / `source`，见 `electron/rag/vector-store.ts:31-43`）。因此词表必须支持**从向量库记录现抽**：

- 来源 A（autoKb 存在时）：`aliases` 的键与值 + 各 chunk 的 `scenarios`。
- 来源 B（本机）：对 `RagRecord.text` / `ref` 跑 `asciiTerms()`，加中文高频术语（可用 `shared/lexicalIndex.ts` 的词频）。
- 来源 C：设置里的手写补充（项目代号、人名、内部简称）。

### 6.4 改动点

1. **`shared/glossary.ts`**（新，纯逻辑）
   - `buildGlossary(sources) → { terms: string[]; contextText: string }`
   - 去重、长度过滤（≥2 字符）、按重要性排序（来源 A > B > C；同来源按出现频次）。
   - **裁剪**：fun-asr 每轮 ≤400 字符、`input_text` ≤5 条 → 按 400 字符切块，最多 5 块；本地 nano 只取前 15 个。
   - 单测：裁剪边界、去重、空来源。
2. **`electron/asr/contract.ts` + `electron/asrHost.ts`**：`WorkerInit` / `AsrHostOptions` 增加
   `glossary?: { terms: string[]; contextText?: string; vocabularyId?: string }`。
3. **`electron/asr/aliyunRealtimeEngine.ts`**（`openSession` 的 opts 扩展）
   - `input.context`：**仅当 model 含 `fun-asr`** 时发（paraformer 不支持，发了可能 task-failed）。
   - `parameters.vocabulary_id`：仅当配置了 ID。
   - **本地 sidecar 专用字段**（如 `parameters.hotwords`）：**仅当 `baseUrl` 匹配 `ws://127.0.0.1` / `localhost`**。云端收到未知参数可能直接 `task-failed` —— 这条护栏不能省。
4. **`tools/funasr_stream_server.py`**
   - `run-task` 解析 `payload.parameters.hotwords` → `Session.hotwords`（`:369-372`）。
   - `_infer_oneshot`（`:148`）传 `hotwords=`；**stream 模式忽略**（不支持热词）。
5. **设置项** `asr.glossary`：开关 + 来源（知识库自动 / 手写补充）+ 可选手写词表 + 可选 `vocabularyId`。
6. **刷新时机**：知识库导入/删除后重建词表并通过 `config` 消息下发；**不要每句重建**。

### 6.5 验收

- 同一段含技术术语的录音，有/无词表的转写对比（人工核对）。
- 确认云端没有因为新参数报 `task-failed`（看 `[worker] stream open` 与 `onError` 日志）。
- 词表大小与准确率的拐点：从 5 / 10 / 15 / 30 个各测一次。

### 6.6 风险与回退

- 词表过大反而降低常规词准确率。
- 未知参数导致 `task-failed`（护栏见 6.4-3）。
- 子业务空间不支持 `vocabulary_id`。
- 回退：开关关掉即完全恢复现状（参数不发）。

---

## 7. P1-2 本地拼音纠错兜底（0 ms、不联网）

### 7.1 定位

在 **ASR worker 出 `segment` / `partial` 之前**做，同步、零网络。partial 也纠（显示更准），但**不得因此延迟 final**。

### 7.2 现状接入点

`electron/asr/worker.ts` 三处直接 post 原文：

- 流式 partial：`:227`
- 流式 sentence：`:243-257`
- 非流式 segment：`:404-419`

### 7.3 设计

新增 `shared/asrCorrect.ts`（纯逻辑）：

```ts
export interface Correction { from: string; to: string; }
export interface CorrectResult { text: string; changes: Correction[]; }
export function correctTranscript(text: string, glossary: string[], opts?: CorrectOptions): CorrectResult;
```

判据（**保守：宁可少改**）：

- 候选窗口：2–6 字中文片段 + 相邻英文 token。
- 与词表项比较**无声调拼音**：完全同音，或编辑距离 ≤1 且词表项长度 ≥3 → 改写。
- **不改**已经正确的英文术语（避免把对的改错）。
- 数字、URL、代码片段一律跳过。

依赖：一个拼音库（需评估**离线可用**与 **asar 体积**；参考 `OPTIMIZATION_PLAN.zh-CN.md` §1 的包体经验，新增依赖必须给体积对比）。

### 7.4 改动点

1. `shared/asrCorrect.ts` + `test/asrCorrect.spec.ts`：**必须包含「不该改」的反例**（正确术语、数字、代码）。
2. `electron/asr/worker.ts`：三处 post 之前调用；**先做 dry-run**（只记日志、不改写）。
3. 日志：`[asr-correct] "瑞迪斯"→"Redis"`（含 dry-run 标记），用于统计误改率。
4. 设置项 `asr.localCorrection`：`off` / `dry-run` / `on`（默认 `off`）。

### 7.5 验收

- 单测覆盖真错例与反例。
- **真实录音的误改率必须为 0**，才允许把默认值从 `dry-run` 提到 `on`。

### 7.6 风险与回退

**误改比错别字更糟**（把对的改成错的）。所以默认 `off` → `dry-run` 观察 → 才 `on`。开关随时回退。

---

## 8. P2 异步 LLM 纠错（允许改写已上屏文字）

### 8.1 现状约束（实现前必须读）

`shared/transcript.ts:63-100` 的 `appendSegment` 会把 **2500 ms 内、≤600 字符的同说话人片段合并进上一条气泡**（`:74-95`），并用 `nextSegmentId`（`:109`）重新分配 id —— `src/App.tsx:417-419` 明确写了「NOT ev.id」。

> **结论：不能只靠 worker 的 segment id 定位气泡。**

### 8.2 设计

1. **主进程**：新增 IPC `llmCorrect`（入参：`text` + `recent`；出参：纠正后文本）。用 `chatOnce` + 小 `maxTokens` + `temperature: 0`；失败/超时**静默**（参考 `llmGate` 的处理，`electron/main.ts:2882-2924`）。
2. **触发时机**：`segment` 到达主进程后**立即异步发起、不 await**；答案请求不等它。
3. **协议**：`shared/protocol.ts` 的 `AsrEvent`（`:918-923`）新增分支
   `{ kind: 'segment-revised'; id: number; before: string; after: string }`。
4. **渲染层**：`src/App.tsx` 维护 `workerSegId → { bubbleId, contributedText }` 映射（**在 `appendSegment` 时记录，含合并情形**）；收到 `segment-revised` 时在对应气泡里做**首次出现的字符串替换**（`before` → `after`），**找不到就静默跳过**（合并后文本可能已变）。
5. **展示**：`TranscriptSegment`（`shared/transcript.ts:8-30`）新增 `rawText?` 保留原文；改动处标记；用户可一键还原。
6. **预算**：只对「看起来像术语/专名」的句子发起（复用 P1-2 的候选检测），避免每句一次调用。
7. **顺序**：纠错若在答案请求发出前返回则用纠错版；否则答案已用原文发出，**不重发**。

### 8.3 验收

- **纠错不得增加首字延迟**（用 `npm run latency:local` 证明）。
- 合并场景的替换不错位（单测：两段合并后收到第二段的 revised）。
- 找不到 `before` 时静默跳过，不报错、不改错气泡。

### 8.4 风险与回退

- 屏幕文字跳变（用户已决定接受）。
- 合并导致替换错位 → 靠「首次出现替换 + 找不到就跳过」兜住。
- 额外计费 → 靠候选检测限流。
- 回退：设置项关掉即不发请求、不改文字。

---

## 9. LOCAL-ASR 本地识别路线评估

### 9.1 为什么这一章是后补的

初版只标注了「本机当前配置下本地 ASR 优化收益为 0」，**没有把"切到本地 ASR"作为一条候选路线评估** —— 这是缺口。但补上评估后的结论是：**本机硬件不适合**（9.2），所以它不是性能优化项，而是**架构 / 隐私选择**。

### 9.2 本机硬件与可行性判定

| 项 | 本机实际 | 判定 |
| --- | --- | --- |
| GPU | **AMD Radeon 780M 核显**（无 NVIDIA 独显，共享显存） | `tools/funasr_device.py:4-12` 的 auto 顺序是 `cuda:0 → mps → cpu`；本机前两者都不可用 → **必然 CPU 推理** |
| CPU | AMD Ryzen 7 8845HS，8 核 16 线程 | 整句 CPU 解码（`OPTIMIZATION_PLAN` §8：600–1900 ms，机器负载敏感）大概率落在区间上沿 |
| 内存 | 31.3 GB，空闲 13.8 GB | 够跑单个模型（Nano ~1.7 GB / paraformer ~880 MB + torch 运行时） |
| Whisper 的 DML | DirectML 支持 AMD 核显 | 但 `electron/asr/engine.ts:104-110` 的 62.5x（encoder DML 117 ms vs CPU 7312 ms）是 **RTX 5070 Ti** 实测，核显 + 共享显存不可类推；同处注释警告 decoder fp16 on DML 会产出垃圾 logits |
| 权重 | `modelsDir` 下只有 `Xenova` | 需下载：Nano ~1.7 GB / paraformer ~880 MB / Whisper ~1.5 GB |
| 运行环境 | FunASR conda env **不存在** | 需按 `requirements-funasr.txt` 建环境（`torch==2.11.0` 未指定 CUDA 变体） |

> **判定：本机走本地 ASR = CPU 推理，与「降延迟」目标直接冲突。**

### 9.3 三档候选与能力对比

| 候选 | 规模 | 语言 | 术语注入 | 流式 | 本机可行性 |
| --- | --- | --- | --- | --- | --- |
| **Fun-ASR-Nano-2512** | 0.8B / ~1.7 GB | zh + en（+ja），7 大方言 | ✅ `generate(hotwords=[...])` | 伪流式（整句重转写，`funasr_stream_server.py:53` `PARTIAL_INTERVAL_MS = 1200`） | CPU 可跑，慢 |
| **paraformer-zh-streaming** | 220M / ~880 MB | zh 强、en 弱 | ❌ **无热词**（热词是 SeACo-Paraformer 的能力） | ✅ 真流式（600 ms 块，`CHUNK_SIZE = [0,10,5]`） | CPU 可跑 |
| **Whisper large-v3-turbo** | ~1.5 GB | 双语强 | ❌ | VAD 切句后整段转写 | 需 DML 或 CPU；核显收益不明 |
| MOSS-Transcribe-Diarize | 实验 | — | — | — | 实验性，不进生产 |

### 9.4 收益与代价（决策用）

| 维度 | 云端 `fun-asr-realtime`（现状） | 本地（Nano） |
| --- | --- | --- |
| 延迟 | 服务端 GPU；**本机 e2e 从未测过** | CPU 整句解码；**本机未测**，按 §8 推断更慢 |
| 隐私 | 音频出本机 | **音频不出本机** |
| 成本 | 按用量计费 | 仅电费 + 一次性下载 |
| 离线 | 不可用 | **可用** |
| 术语注入 | `input.context`（≤400 字符/轮）+ `vocabulary_id` | `hotwords`（建议 5–15 个） |

### 9.5 决策判据（不要为了「本地」而本地）

1. **先测云端 e2e 基线**（见 9.7 / 附录 B）—— 现在没有这个数字，任何「本地更慢/更快」都是推断。
2. 目标是**延迟** → 本机应保持云端。
3. 目标是**隐私 / 成本 / 离线** → 本地是架构选择，必须先接受延迟代价，再按 9.6 优化后重测。
4. 两条路线的术语注入**共用同一份词表**（P1-1 的 `shared/glossary.ts`），所以**先做 P1-1 不会浪费**。

### 9.6 本地 ASR 专属优化清单（**仅在有独显的机器上才有意义**）

| # | 位置 | 现状 | 优化方向 |
| --- | --- | --- | --- |
| 1 | `tools/funasr_device.py:4-12` | auto 回退顺序 `cuda:0 → mps → cpu` | 确认 torch 是 CUDA 版；显式指定 device，避免静默回退到 CPU |
| 2 | `tools/funasr_stream_server.py:58` | `ThreadPoolExecutor(max_workers=1)`，them/me 两通道共用一个推理线程 | 两通道并发时串行 → 可提到 2（需实测显存与线程竞争） |
| 3 | `electron/asr/worker.ts:356-357` | `pump()` 在 `partialBusy` 时早退 → **在跑的 partial 会挡住刚关闭的 final** | 让 final 优先（中止或让路 partial） |
| 4 | `electron/asr/worker.ts:82` | `PARTIAL_INTERVAL_MS = 1400` | partial 是整段重转写，CPU 上很贵 → 按机器调大或关掉 |
| 5 | `electron/asr/worker.ts:65` | `KEEPWARM_IDLE_MS = 45_000` | 保 GPU 不冷（避免 ~3.5 s 冷尾）的代价与收益按机器调 |
| 6 | `tools/funasr_stream_server.py` `_finalize_oneshot` | 整句缓冲含 600 ms 前滚块 | 裁剪到语音区间可缩解码时间，**但 §8 已记踩坑**：前滚偏移没算对会把词切掉（「测试」→「嗯，那咋？」），重做必须先算对偏移 |
| 7 | `electron/asr/engine.ts:112` | `DECODER_THREADS = 6` 写死 | 按核数定（q8 decoder 走 CPU） |
| 8 | `tools/funasr_stream_server.py` `--model` | `both` 会同时加载 nano + paraformer | 只加载在用的那个（`electron/funasrSidecar.ts` spawn 时已只传一个；**手动起 sidecar 时注意别用 `both`**） |
| 9 | FunASR `AutoModel` | `ncpu` 默认 4 | 按核数设 |
| 10 | `electron/asr/engine.ts:104-110` | encoder fp16 on DML | 核显上必须重测；decoder fp16 on DML 会产出垃圾 logits |

### 9.7 缺失的测量工具（**前置项**）

- `tools/latency-asr-local.sh` 是 **Linux 专用**：PipeWire 监听 + `~/.config/MeetingAssistant` + `tools/sandbox-preflight.sh`，Windows 上跑不了。
- **Windows 上目前没有可用的 ASR e2e 脚本** → 必须先补一个（口径见 10.5），否则「云端 vs 本地」无法比较。
- **归属（已定）：脚本进仓库**，与 `tools/latency-asr-local.sh` 并列 —— 它与机器无关，属于通用工具：
  - 新文件 `tools/latency-asr-win.mjs`（Node，与仓库现有 `tools/*.mjs` 一致；不用 `.ps1`，避免编码与执行策略问题）
  - `package.json` 新增 `"latency:asr:win": "node tools/latency-asr-win.mjs"`
  - **只有本机测得的数字与覆盖配置留在 `local-tuning/`**
- 可复用的现有工具：`tools/asr-harness.mjs`、`tools/rt-asr-smoke.mjs`、`tools/seed-asr.cjs`、`npm run smoke:asr:realtime`。

---

## 10. LOCAL 本机底层优化（**不进 git**）

### 10.1 目录

`D:\Work\MeetingAssistant-local-tuning\`（仓库外）：

```
local-tuning/
  README.md        # 本机结论 + 复现步骤（换机器重做）
  measure/         # 本机专用的一次性探针与包装脚本（通用测量工具在仓库 tools/，见 9.7）
  env/             # 环境层覆盖清单（电源计划、进程优先级、代理、杀软排除）
  patches/         # 确需改代码时的外部 patch（慎用，见 10.4）
  ab/              # A/B 记录：日期 / 配置 / 数字 / 结论
```

### 10.2 零代码层（先做，收益最大）

1. **网络路径（首字的大头）**：DeepSeek 与阿里云的直连 vs 代理、DNS、连接复用。
   依据：11-27 实测首字 0.8 / 2.9 / 0.8 s，而应用侧开销只有 1–4 ms（`OPTIMIZATION_PLAN` §5）。
2. **电源计划**（高性能）、GPU 驱动、杀软排除、关闭后台占用。
3. **进程优先级 / CPU 亲和性**：Electron 主进程、ASR utilityProcess、embedWorker。

### 10.3 需 patch 层（后做，且要判断是否上游）

> 表中 #3 / #4 / #5 在本机当前配置（`cloud-realtime`）下不生效；一旦按第 9 章切到本地 ASR，它们就变成主线，详见 9.6。

| # | 位置 | 问题 | 本机是否生效 |
| --- | --- | --- | --- |
| 1 | `electron/rag/embedWorker.ts:111-114` | `pipeline()` **没传 `device` / `session_options`**（对比 `asr/engine.ts:253-257` 传了）→ embedding 走 CPU 默认线程 | ✅ 本机唯一算力可调点（热 31–36 ms / 冷 560 ms） |
| 2 | `src/App.tsx:465-480` | 每个 delta 都 `setSessions(list => list.map(s => ({...s, turns: s.turns.map(...)})))` → 长会话下每 token 重建整个数组 | ✅ 渲染进程（本机还是 webaudio 采集宿主） |
| 3 | `electron/asr/worker.ts:356-357` | `pump()` 在 `partialBusy` 时早退 → **在跑的 partial 会挡住刚关闭的 final** | ❌ 只影响 `local` 后端，本机走 `cloud-realtime` |
| 4 | `tools/funasr_stream_server.py:58` | `_executor` `max_workers=1`，them/me 两通道共用一个推理线程 | ❌ 本机未启用 |
| 5 | `electron/asr/engine.ts:112` | `DECODER_THREADS = 6` 写死 | ❌ 本机未用 Whisper |
| 6 | `rag/index.json` 19.6 MB | 加载 / 解析 / 搜索成本 | ✅ |

### 10.4 上游规则与代价

- **与机器无关的缺陷（#2、#3）验证有效后应上游**；只有机器相关常量（线程数、device、网络）留本地。长期把通用修复放在仓库外会变成维护债。
- 外部 patch 的代价：`patches/` 目录在仓库内，`patch-package` 在 `postinstall` 应用 → **工作区会变脏**，需要 `git update-index --skip-worktree` 或本地分支兜住。

### 10.5 测量口径（先定口径，再写脚本）

- **首字五点拆解**：语音结束 → segment 到达主进程 → 检索返回 → 首个 delta → 渲染上屏。
- 复用现有工具：`npm run latency:local`（离线 mock，门禁 TTFT p95 ≤ 50 ms）、`npm run latency:llm`（provider，Key 只经使用者 shell）、`npm run latency:spec`。
- **ASR e2e 必须补 Windows 版**（`tools/latency-asr-win.mjs`，见 9.7）：口径沿用 `tools/latency-asr-local.sh` 的两个日志行 —— `[worker] seg ... infer=Nms`（引擎耗时）与 `[asr] #N ... e2e Nms`（用户实际等待）。若 `e2e ≫ 300 ms hangover + infer`，差额是排队或时间戳重建偏差，不是模型速度。
- **云端 / 本地必须用同一段录音、同一份口径**测，否则不可比。
- 渲染：长会话（500 段 + 20 turns）下的 delta 上屏延迟。
- **每次 A/B 只改一个变量**，记录进 `ab/`。

---

## 11. 实施顺序

| 里程碑 | 内容 | 理由 |
| --- | --- | --- |
| **M0** | 补 `tools/latency-asr-win.mjs`（**进仓库**）+ `npm run latency:asr:win`，测出**云端基线** | 没有基线，第 9 章的路线选择与 P0-2 的 A/B 都无法判断 |
| **M1** | KB-1 分档注入 + P0-1 迁移 + LOCAL 零代码测量 | 收益确定、风险可控；测量先行才能判断后面值不值 |
| **M2** | P1-1 术语表（先做云端 `input.context`） | 0 额外延迟、收益最直接；词表两条路线共用，不会浪费 |
| **M3** | P1-2 dry-run 观察 → 误改率 0 才开 `on` | 误改风险高于收益，必须先观察 |
| **M4** | P0-2 A/B（只有明显更好才改默认） | 有把已修好的 872 ms 退回去的风险 |
| **M5** | P2 异步纠错 | 依赖 P1-2 的候选检测；改动面最大，放最后 |
| **M6** | 仅当目标是隐私/成本/离线：按 9.6 优化后重测本地 ASR | 本机只能 CPU，延迟代价必须先量化再决定 |

---

## 附录 A：需要新增的清单

**新文件（纯逻辑 + 单测）**

- `shared/ragTiers.ts` + `test/ragTiers.spec.ts`
- `shared/glossary.ts` + `test/glossary.spec.ts`
- `shared/asrCorrect.ts` + `test/asrCorrect.spec.ts`

**测量工具（归属已定：进仓库）**

- `tools/latency-asr-win.mjs`（新）：Windows 版 ASR e2e 测量，口径见 9.7 / 10.5。
  与机器无关，与 `tools/latency-asr-local.sh` 并列。
- `package.json` 新增脚本：`"latency:asr:win": "node tools/latency-asr-win.mjs"`。
- 留在 `local-tuning/` 的只有**本机测得的数字**与**机器相关覆盖配置**。

**协议（`shared/protocol.ts`）**

- `RagHitView`：增加原始分数（`cosine?` / `lexical?`）或 `tier`
- `AsrEvent`：新增 `{ kind: 'segment-revised'; id; before; after }`
- `TranscriptSegment`（`shared/transcript.ts`）：新增 `rawText?`

**Worker 契约（`electron/asr/contract.ts` + `electron/asrHost.ts`）**

- `WorkerInit.glossary?: { terms: string[]; contextText?: string; vocabularyId?: string }`
- `WorkerInit.streamMode?: 'per-utterance' | 'persistent'`

**设置项（`electron/settings.ts`）**

- `llm.speculativeAskMigrated?`（一次性迁移标记）
- `rag.tieredInjection`
- `asr.glossary`（开关 / 来源 / 手写词表 / `vocabularyId`）
- `asr.streamMode`
- `asr.localCorrection`（`off` / `dry-run` / `on`）
- `llm.asyncCorrection`

**IPC**

- `llmCorrect`（主进程，异步、静默失败）

**新常量**

- `MAX_RAG_CONTEXT_WEAK_CHARS`（建议 600）
- 分档阈值 `T_STRONG = 0.55` / `T_WEAK = 0.35` / `T_LEXICAL = 0.30`（初值，需校准）

---

## 附录 B：待实测 / 待确认清单

1. **云端 `fun-asr-realtime` 在本机的单句 e2e —— 从未测过**（`settings.json` 里的 `verification.latencyMs: 3181` 是连接测试，不是单句 e2e）。这是第 9 章路线选择与 P0-2 A/B 的共同前提。
2. **Windows 版 ASR e2e 脚本**（现有 `tools/latency-asr-local.sh` 是 Linux 专用）。
3. 本地 ASR 在本机（8C16T、无 CUDA）上的真实 e2e —— 只有拿到这个数，才能说「本地比云端慢多少」。
4. Whisper encoder fp16 on DML 在 **AMD 780M 核显**上的可行性与收益（现有 62.5x 是 RTX 5070 Ti 数据）。
5. 分档阈值的实际取值（需 `npm run kb:eval` 校准）。
6. RAG 块对首字的**实际**代价（有/无 `ragContext` 的 A/B）。
7. `persistent` 流式是否真的比 `per-utterance` 快（5 连播 e2e）。
8. 词表大小与准确率的拐点（5 / 10 / 15 / 30）。
9. 拼音纠错在真实录音上的误改率（必须为 0）。
10. 云端是否接受新增参数（子业务空间 / paraformer 不支持 `context`）。
11. 本机 embedding 走 DML 的可行性与收益。
12. 网络层：直连 vs 代理对首字的实际差。

---

## 实施记录（2026-12-23）

本节只记**与上文方案不同的地方**，以及每个结论的证据类型。没写的部分就是按上文实现的。

### M0 — `tools/latency-asr-win.mjs`

- 已进仓库（`npm run latency:asr:win`），与 `tools/latency-asr-local.sh` 并列。
- 与 Linux 版的差别：不依赖 PipeWire / 桌面会话 / `~/.config`；直接驱动 `out/main/asrWorker.js`，从 worker 自己的 `segment` 消息读 `speechEndTs` / `inferStartTs` / `inferEndTs`，而不是解析日志行（日志格式一改就静默失准）。
- 后端选择：`--backend local|cloud-realtime` > 环境变量 > 本机 `settings.json`。云端只认 `MC_RT_KEY` 环境变量（存储的 key 是加密的，脚本不解密）。
- **实测状态：本机未拿到云端基线。** 当前环境没有 `MC_RT_KEY`，脚本按设计回答
  `ASR_E2E_FAIL: cloud streaming ASR needs a plaintext key`。测量链路本身已用本地 mock 验证（`test/latencyAsrWin.spec.ts`：固定 400 ms 延迟的模拟服务，断言报告的 e2e 与之相符、无片段时退出码非 0）。
- 待你补的一次运行：`MC_RT_URL=… MC_RT_KEY=… npm run latency:asr:win -- --passes 5 --out local-tuning/ab/<date>.json`。

### KB-1 — 分档注入

- 新增 `shared/ragTiers.ts`：`planRagTier` + `questionOverlap`。
- 与方案的差别：**`questionOverlap` 是「问题被资料覆盖的比例」，不是 `questionSimilarity` 的 Jaccard。** 召回块 600–2000 字，Jaccard 会被长度摊薄到接近 0，测不出「这段在讲我问的事」。`questionSimilarity` 仍是备答门槛要用的那个（问的是「是不是同一个问题」）。
- `RetrieveResult` 新增 `tier: TierPlan`；`hits[].cosine` 保留**未取整**的原始 cosine（取整会让 0.5499 越过 0.55 的门槛）。`toHitView` 的 `score` 取整规则没动。
- 分档在 `RagService.planTier` 里算，输入是**融合前**的两个通道原始分；`none` 档直接返回空 `hits`，因此 web 兜底仍只在「真的没有可注入内容」时触发。
- 措辞：`formatRagContext` 新增第三参 `{wording, budgetChars}`；`buildAnswerMessages` 的 `ask` 三分支按 `advisory` 分叉，弱相关不再出现「以资料为准」。`rag.tieredInjection = false` 时 `planRagTier` 恒返回 `strong/2000/authoritative`，与改前逐字节一致（有测试钉住）。
- **`tStrong` 改为 0.70，未沿用方案初值 0.55。** 0.55 是备答门槛，而方案 §3.2 记录的实测反例 cosine 正是
  0.614 —— 用 0.55 等于让这条反例继续被当作事实注入。以它为锚点定 0.70。
- **`questionOverlap` 改为「最长连续匹配段（≥3 字）」。** 逐 bigram 覆盖率在同一条反例上对普通段落
  测出 0.78，单靠词法即可越过 `tLexical`。另：弱档在一行超过预算时改为截断而非返回空块（空块会让
  web 兜底被误判为「已有资料」而不触发）。
- **仍需校准。** 0.35 / 0.30 无实测支撑，`npm run kb:eval` 尚未在本机跑过（本机 `kbIndex` 为空）。
  日志已按方案输出 `[rag] tier=… cos=… lex=… kb=… dense=…`，观察一周再定默认。

### P0-1 — 投机作答默认开

- 默认 `true`；一次性标记 `llm.speculativeAskMigrated` 在 `mergeSettingsWithDefaults` 里生效，**并在启动时写回**（否则每次启动都会重新迁移）。
- 与方案的差别：**用户在设置里保存过这个开关，就算「显式选择」** —— `applyPatch` 会同时打上标记。方案只说「之后尊重用户选择」，没规定「选择」从哪里开始算；不这样做的话，用户关闭后重启一次就会被迁移回 true。
- 计数：`shared/specAskStats.ts`（纯聚合，无题面），渲染层每分钟推一次给主进程，出现在诊断报告的 `Speculative ask` 一行（`fired=… replaced=… retract=…%`）。
- **真实会议 3 场的验收未做** —— 那需要真跑会议。开关本身可随时一键关。

### P1-1 — 术语表

- 新增 `shared/glossary.ts`（`buildGlossary` / `contextMessages` / `inputContextFor` / `isLocalEndpoint`）与 `electron/asr/glossarySources.ts`（`collectGlossary`、`extractAsciiTerms`）。
- 与方案的差别：方案列的三类来源之外，**`contextText` 与 `hotwords` 一次只生成一份**，主进程在**每次 ASR 启动时**构建（不按句构建），来源顺序 KB 别名/场景 > 向量库记录 > 手写。
- 护栏（方案要求「不能省」）：`input.context` 只在 model 含 `fun-asr` 时发；`parameters.hotwords` 只在 `baseUrl` 是 `ws://127.0.0.1|localhost` 时发。两条都由 `buildRunTaskPayload` 单测钉住，且被丢弃时会打一行日志（静默丢弃会被误读成「词表没用」）。
- sidecar：`tools/funasr_stream_server.py` 解析 `payload.parameters.hotwords` 并传给 `_infer_oneshot` 的 `generate(hotwords=…)`；**stream 模式忽略**（paraformer 没有热词）。最多 15 个，超出的在服务端再截一次（那是别的进程，不能信任调用方）。
- **未实测**：真实录音的转写对比、云端是否接受新参数、词表 5/10/15/30 的拐点。本机没有可用 Key，也没有 funasr 环境。

### P0-2 — 流式长连接开关（默认不动）

- 新增 `electron/asr/streamPolicy.ts`（`closesSessionOnVadSegment`）与 `electron/asr/streamClock.ts`
  （锚点窗口）。`WorkerInit.streamMode` / `AsrHostOptions.streamMode` / `StreamingSessionOptions.streamMode`
  透传；设置项 `asr.streamMode`（默认 `per-utterance`，非法值回落）。
- `persistent` 分支：本地 VAD 报 `segment` 时**不** `closeStream`，持续 `push`；唯一的关闭路径是
  `STREAM_IDLE_CLOSE_MS` 的空闲回收（以及 flush/shutdown）。
- `run-task`：仅 `streamMode === 'persistent'` 时追加 `max_sentence_silence: 800`、`heartbeat: true`、
  `multi_threshold_mode_enabled: true`。800 是文档范围 200–6000 内、且避开 fun-asr 默认 1300（那会让
  长连接比它替代的 300 ms 本地挂起更慢）。`per-utterance` 的帧与改前**逐字节一致**（有测试钉住）。
- 锚点窗口：`recordPushedAudio` 只为最近 60 s 的音频保留锚点。长连接下锚点原来会无限增长、扫描也随
  会话变长；`captureWallAt` 对窗口外的时间回落到 `epoch + ms`（与原来无锚点时的回退一致）。
- 设置 UI：设置 → 语音识别 →「流式会话方式」（`asr.streamMode` 变化会重建 ASR 引擎，同 `glossary`）。
- **未做 A/B**：`npm run latency:asr:win -- --backend cloud-realtime` 需要 `MC_RT_KEY`；5 连播实测
  仍然缺。判据未满足前默认保持 `per-utterance`（方案 §5.5）。

### P1-2 — 本地拼音纠错（默认关闭）

- 新增 `shared/asrCorrect.ts`（`correctTranscript` / `withinOneEdit`）、`electron/asr/correctionRunner.ts`
  （`runLocalCorrection` 的 `off`/`dry-run`/`on` 三模式）与 `test/asrCorrect.spec.ts`（18 例）。
- **依赖与体积对比**（方案要求新增依赖必须给）：`pinyin-pro@3.29.5`（MIT，无传递依赖），
  unpacked **950 KB**（`dist` 942 KB：CJS 320 KB + ESM 621 KB + `types` 87 KB）。相对
  `OPTIMIZATION_PLAN` §0 记录的优化后 `app.asar` 52.3 MB 约 **+1.8%**。这是本轮唯一新增的运行时依赖；
  若要压掉这部分，可把它改成 devDependency 让 electron-vite 打进入 `asrWorker` 的 bundle（未做）。
- 判据按方案实现但不放松：只比较 **2–6 字纯 CJK 窗口**；完全同音，或（词表项长度 ≥3 且无声调拼音
  串编辑距离 ≤1）才改写；**不改 ASCII**（所以正确的英文术语不会被改）；候选本身已是词表项、同音对应
  多个词表项（歧义）、数字相邻、行内/围栏代码与 URL 一律跳过。
- 接入点：worker 四处 post 之前（流式 partial / 流式 sentence / 本地 partial / 本地 segment），经
  `runLocalCorrection` 按模式处理；`dry-run` 只打 `[asr-correct] (dry-run) "…"→"…"` 不改字；`on` 才
  改写；`off` 时函数立即返回（零成本）。设置项 `asr.localCorrection` 默认 `off`，UI 在
  设置 → 语音识别 →「本地术语纠错」；改变量会重建 ASR 引擎。
- **未做验收**：真实录音上 `dry-run` 观察误改率（必须为 0 才允许把默认提到 `on`）。因此默认保持 `off`。
  另：纯拉丁词表项（如 Redis）无法用拼音比较，本项不处理（由 P1-1 热词覆盖）。

### P2 — 异步 LLM 纠错（默认关闭）

- 协议：`AsrEvent` 新增 `{ kind: 'segment-revised'; id; before; after }`；`shared/transcript.ts` 的
  `TranscriptSegment` 新增 `rawText?`，并新增纯函数 `recordSegmentOrigin` / `applySegmentRevision` /
  `revertSegmentRevision`。
- 主进程：`llmCorrectLine(text, recent)` —— `chatOnce` + `temperature: 0` + 小 `maxTokens`（按行长
  限 64–400）+ 4 s 超时；失败/超时静默返回 null；并暴露 IPC `llmCorrect`（入参 text+recent，出参：
  纠正后文本或原文）。`segment` 到达主进程后**立即 `void` 异步发起、不 await**；答案请求不等它。
  预算：`looksTechnical(text, glossary)` 复用 P1-2 的候选检测（Latin token / 词表项 / 拼音同音候选），
  只对术语相关的行发起，避免每句一次调用。
- 渲染层：`App.tsx` 按会话维护 `workerSegId → { bubbleId, contributedText }`（`appendSegment` 时记录，
  含合并情形）；收到 `segment-revised` 时在对应气泡里做首次出现替换（`before` → `after`），找不到就
  静默跳过；`rawText` 保留原文，气泡显示「已纠错」和一键「还原」。
- 设置项 `llm.asyncCorrection`（默认 `false`）；UI 在 设置 → 通用 →「异步 LLM 纠错」。
- 顺序：debounce 路径的 `askLlm('continuous')` 在实际发请求时从 `sessionsRef` 读最新文本，因此纠错若
  在答案请求发出前返回，答案用纠错版；投机路径立即发出后不重发（方案 §8.2-7）。
- **未验收**：真实会议观察与额外计费统计；故默认关闭。

### 没做的（明确留在此处）
- LOCAL 本机优化：按方案留在 `D:\Work\MeetingAssistant-local-tuning\`（仓库外），本轮未动。
- 真实设备上的验收项：P0-2 5 连播 A/B、P1-2 真实录音误改率、P2 真实误改观察、KB-1 阈值 `kb:eval`
  校准、云端 ASR 基线 —— 都需要真实 Key / 真会议 / 本机不存在的环境，方案里仍标为「待测」。
