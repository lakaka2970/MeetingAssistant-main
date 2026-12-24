# MeetingAssistant v1.0.4

补丁 + 功能版本 · 修好「检查更新」并让它真的能装上，同时把知识库与回答质量重做 · A patch, a feature, and a rebuild: the update check works and can install, and the knowledge base finally answers

> ⚠️ 安装包**未做代码签名**，Windows 会弹安全提醒；请只从本项目的 Releases 页面下载。
> ⚠️ The installers are **not code-signed**, so Windows will warn you. Download only from this project's Releases page.

> 完整变更对比 / Full diff: [v1.0.3...v1.0.4](https://github.com/lakaka2970/MeetingAssistant-main/compare/v1.0.3...v1.0.4)

---

## 中文

### 下载哪个

| 文件 | 类型 | 能不能自己更新 |
|---|---|---|
| `MeetingAssistant-1.0.4-win-x64.exe` | 安装版（NSIS，当前用户，无需管理员） | **能**，本版的新功能就是这个 |
| `MeetingAssistant-1.0.4-linux-amd64.deb` | Debian 包 | 不能（本版范围外，仍用「打开下载页面」） |
| `MeetingAssistant-1.0.4-linux-x86_64.AppImage` | 免安装单文件 | 不能（同上） |

从 v1.0.3 / v1.0.2 直接覆盖安装即可，设置与会话数据不会被删除（`%APPDATA%\MeetingAssistant\`，卸载也不清）。
Windows 只有一个包。**本版起不再发布免安装版（portable）**：v1.0.0–v1.0.3 期间它一共被下载 2 次，安装版是 5 次；它每个 Release 多占 118 MB，"没有管理员权限也能装"这点当前用户的 NSIS 安装版本来就覆盖了（静默、不弹 UAC），而它又是唯一一种 electron-updater 装不了的 Windows 形态——继续发它，等于继续发一个用不上本次新功能的包。手上还有旧 portable 的人：直接用安装版覆盖安装即可，设置与数据都在 `%APPDATA%\MeetingAssistant\`，不会丢。Linux 配置目录是 `~/.config/MeetingAssistant/`；macOS 本次**仍然没有**安装包。

### 这个版本做三件事

#### 一、修好被 v1.0.3 发布方式打断的「检查更新」

现象：v1.0.3 发布后，任何机器上点托盘 **检查更新**（或开启了「启动后自动检查一次」）都回答

```
检查失败：响应里没有可识别的版本号
```

而且这一次失败会把当天的自动检查额度用掉，用户看到的是"更新检查永远不可用"。

原因：这个功能只读 GitHub Release 的 `tag_name`。v1.0.3 是通过**不打 tag** 的方式发布的，`tag_name` 变成 GitHub 自己生成的 `untagged-80a09d0fbd742b197601`，版本号只剩在 Release 标题里。网页看着一切正常，程序读不到版本。

修复：`tag_name` 仍是唯一权威——打了 tag 的 Release 判断结果不受标题影响；只有 `tag_name` 解析不出版本时才回退读标题，且**同样要求它能解析成 `1.2.3` 这种纯数字版本**，解析不出照旧回答失败。「不猜」这条规矩没动。`html_url` 仍只接受 `https://` 才交给系统打开。

本机对**线上真实 payload** 验证过（不只跑单测）：

| 客户端版本 | 修复前 | 修复后 |
|---|---|---|
| 1.0.3 | `检查失败：响应里没有可识别的版本号` | `已是最新（v1.0.3）` |
| 1.0.2 | `检查失败：响应里没有可识别的版本号` | `发现新版本 v1.0.3` |

同时 CI 的发布步骤补上了 `tag_name` / `name`，`latest.yml` 也纳入产物——下面那件事依赖它。

#### 二、有新版本时，可以在应用里装

设置 → 通用 → 更新检查 多了一个开关：**发现新版本时提示我下载并安装**。**默认关闭**。打开后的流程是：

1. 托盘或设置里**检查更新** → 发现新版本；
2. 托盘多一行 **下载并安装 v1.0.4**，浮层出现一条安装状态条；点它才开始下载（约 118 MiB），状态条显示真实百分比；
3. 下载完成后状态条变成 **安装并重启**，点它会弹出**第二次确认**——写明应用会退出、安装完自动重新打开、正在进行的转写会中断；
4. 你点确认，才交给安装程序静默覆盖安装并重启。设置、会话、题库都不会丢。

三条它**不会**做：不会自己下载（没点第 2 步就不动网络）、不会自己安装（没点第 4 步就不动）、不会自己重启。这三条不是承诺在注释里，是被测试钉住的：库的三个默认值（`autoDownload`、`autoInstallOnAppQuit`、`disableWebInstaller` 在 electron-updater 6.8.10 里前两个默认是 `true`）都被显式覆盖，并有对照测试防止以后被改回去。

**这台机器能不能用，应用会直接告诉你**：Linux 包、开发环境、以及 v1.0.4 之前留下的旧 portable 文件都不会出现那个开关可用的样子——设置里会写明具体是哪一种（例如"当前是免安装版（portable），只有安装版能自己更新"），而不是给你一个点不动的按钮。识别逻辑保留着，正是为了给还在用旧文件的人一个说法。

**未签名这件事在自动更新里意味着什么**，说清楚不藏：

| 层 | 有什么 | 没什么 |
|---|---|---|
| 传输 | 到 github.com / objects.githubusercontent.com 的 https | 无证书钉扎 |
| 完整性 | `latest.yml` 里的 SHA-512 逐文件校验 | 与每个产物旁边的 `.sha256` 手动校验并存 |
| 来源真实性 | GitHub 账号与 Releases 页面 | **没有代码签名**，因此没有 Authenticode 可验（electron-updater 在没有 `publisherName` 时不执行签名校验） |

结论：这条链的安全性等于"github.com 的 https 没被中间人换包"。所以本版**没有**把"更新源镜像"这个口子开放出来——镜像上的 `latest.yml` 被换掉时，手上只剩一个和文件同源分发的哈希，那不构成独立防线。连不上 GitHub 的用户继续用「打开下载页面」自己下。

#### 三、知识库与回答质量重做

**先说一个一直没被发现的故障：嵌入 worker 从来没连上过。** 它用的是 `child_process` 那套
`process.on('message')`，而 Electron 的 `utilityProcess` 只从 `process.parentPort` 投递消息——
初始化指令永远收不到，worker 一声不响地等着，直到客户端 90 秒超时把它杀掉。表现就是知识库状态
一直停在「加载中」，而这背后：

- **备答命中完全不可用**（它走向量检索）；文档库、简历/JD 的语义召回、事实一致性同理。
- 预切分的精选知识库有一条**不依赖模型**的词法通道，所以它仍在召回——但只能靠字面重合，
  「非极大值抑制 ↔ NMS」这种同义说法、跨域词撞车都纠正不了，也永远不会命中你准备的答案。

改成 `parentPort`（与语音识别 worker 同一写法）之后，向量这条路才第一次通电。**这是本版回答
准确性的主要来源。**

**回答变短、变实。** 篇幅档位（精简 / 标准 / 详细）此前只在面试提词路径生效，「随便问」整段跳过
风格层，标准档经常回一篇详细级长文。现在三档在两种模式都生效，各自带硬字符上限和 `max_tokens`
兜底。同时新增两条共用约束：

- 不出现「知识库 / 资料 / 检索 / 召回 / 依据你项目资料」这类暴露来源的措辞，不请你贴代码、
  不承诺「逐行核对」；不确定的细节直接省略。
- 召回材料与问题相关时，核心结论与关键术语必须进回答，材料里的数字与口径不得改写；
  材料之外不编造经历与指标。

**命中你准备的答案时，不再把原话贴在最上面。** 以前是先把备答原样印出来，再让模型「在它基础上
充实」，且**禁止改动其中任何事实**——一旦语义检索认错题，错的那段会用你的口吻被念出来。实测过一个
真实错例：问「易播项目用了哪几个线程池」，召回的是「进程可以创建多少线程」，cosine 0.614、字面重合
0.036。现在备答和召回资料一起作为参考交给模型，两者冲突以资料为准；命中门槛也加了词法校验：
没有共同措辞时必须 cosine ≥ 0.80（真正的同义改写实测 ≥0.87，不受影响）。

**检索更准。** 词法 + 语义两路用 RRF 融合，修跨域词撞车（costmap ↔ C++ map、观察者 ↔ 工厂）；
术语别名消歧把评测集 Hit@5 提到 1.0；「它 / 前者 / 那…呢」这类指代追问会自动带上上一问去检索，
但提示词里仍是你的原话。

**建库从「懂格式才行」变成一次点击。** 设置 → 知识库多了两个按钮：

- **批量构建知识库…**：选文件或文件夹，按 `##` 小节 / 题号 / 段落结构切分（不做滑动窗口），
  用你已配置的对话 key 生成检索关键词与别名，产出索引后自动绑定。原来的精选知识库不动，
  随时可以用旧的「选择知识库目录」切回去。
- **建立语义索引**：把已绑定的知识库向量化，一次建好、离线可用，中途崩溃会跳过已完成部分继续。
  它需要下载本地嵌入模型 bge-m3（约 620 MB）；不建也能用词法检索，只是跨域词撞车纠正不了。

**PDF 导入的问答对不再被截断。** 硬换行的 PDF 里一个问句会跨两行，解析器以前只认最后一行，
于是「命中你准备的答案」拿到的常是「什么」这种碎片 —— 实测一份机器人方向八股 PDF，90 条问答里
39 条问题不到 8 个字，81 条答案还把下一题的编号吞了进来。现在解析前先把软换行接回去，同一份文件
只剩 1 条碎片、3 条答案仍带编号（那几条本来就不是问句）。**已经导入过的文件要移除后重新导入
才会生效**，旧索引里的记录不会自动改写。

**表格终于能看了。** 回答里的 Markdown 表格以前会把 `|` 原样印出来，挤在换行的正文里；现在渲染成
真正的表格，列宽按表头对齐，宽表横向滚动。

**顺带快了不少。** 纯文本回答此前只要开了「视觉回答」就走非流式的视觉通道，要等完整结果一次性
返回——现在只有真的带图片才走视觉，文字回答重新流式输出；前缀预热重新生效；「随便问」的 system
头改成跨题字节稳定，第二问起能吃上服务商的前缀缓存；历史按总字符预算裁剪，最近一轮保持完整；
空补全自动重试一次。

> 代价说清楚：稳定前缀里加了口吻与忠实度约束，**升级后服务商侧的前缀缓存会冷一次**。之后只要
> 你不改设置，字节就不再变。

### 四、首字更快、术语更准（默认生效）

三件事都落在「说完 → 看到答案」这条链上，都会**改变默认行为**，所以每条都写了怎么关回去。

| 改动 | 默认 | 怎么关 | 你要付出的东西 |
|---|---|---|---|
| **提前作答**：一问完就发请求，如果他还在继续说，撤销并合并成一个问题重问 | **开**（v1.0.3 是关） | 设置 → 通用 → 提前作答 | 猜错时可能多一次计费调用（最多连续撤销 2 次；已经显示出来的答案不会被撤回） |
| **知识库分档注入**：检索到的资料按置信度决定注入多少、用什么口气 | **开** | 设置 → 知识库 → 分档注入 | 弱相关时资料只给 600 字而不是 2000 字，若真的该用而判成弱相关，模型看到的东西更少 |
| **领域术语表**：把知识库里的术语与缩写提前交给识别引擎 | **开** | 设置 → 语音识别 → 领域术语表 | 词表过大反而会降低常规词准确率；本机按 15 个上限裁剪 |

提前作答省的是**固定等 1100 ms**那一段：以前每句话关闭后都要干等 1.1 秒确认「他说完了」，现在先发请求、说错了再撤。这一版把它的默认值打开了，因为默认关等于把这 1.1 秒白送。诊断报告里新增一行 `Speculative ask: fired=… replaced=… retract=…%`，跑几场会就能看出撤销率；觉得不划算随时关掉。

分档注入修的是一个具体的错：以前只要检索到任何东西（哪怕相关度只有 0.2），提示词都会写「项目、代码、数字以资料为准」——等于要求模型把噪声当事实念出来。现在弱相关的资料会明说「可能相关，仅在确实对得上时采用」，并且不再吃满 2000 字（那是**未缓存**的 prefill，直接加在首字上）。

术语表是唯一**零延迟**的准确率手段：引擎在建立连接时就收到词表，不需要事后再纠一遍。来源是你绑定的知识库（术语别名、小节关键词）、已导入的资料、以及设置里手写的补充。

### 谁应该升级

- 依赖托盘「检查更新」的人：现在它才真的在工作。
- 用 **Windows 安装版**、希望不用自己找下载页的人。
- **之前觉得「知识库好像没用」的人**：备答命中此前确实一次都没生效过，这一版才通电。
- 用「随便问」觉得回答太长、太像文章的人：现在按档位收住，标准档不再回长文。
- 只关心老功能稳不稳、不想让回答风格变化的人：这一版的口气与长度有可见变化（更短、更口语、
  精简/标准不再输出代码块），可以等下一个版本再升。

### 已知问题与本版没测的

- **语义索引不是开箱即用的**：第一次点「建立语义索引」要下载 bge-m3（约 620 MB），下不下来或
  机器带不动 ONNX 时，检索会退回纯词法——能用，但跨域词撞车纠正不了。中途崩溃会跳过已完成语块
  继续，不会从头再来。
- **回答风格变了，且不可单独关掉**：精简 / 标准两档现在明确要求「用文字讲思路，确需贴代码时最多
  3 行」。想看完整代码片段就切到「详细」档。表格渲染只是兜底——风格指令仍然要求短回答别用表格。
- **备答命中变严了**：没有共同措辞的问题，cosine 要 ≥ 0.80 才算命中（实测真正的同义改写 ≥0.87）。
  这条是为了不再把相邻但不同题的答案念出来；代价是极少数措辞完全不同的改写可能漏命中，此时模型
  仍会照常作答，只是不再带着你准备的答案。
- **隐身（🕶）在部分机器的整屏共享里显示为一个纯黑矩形，而不是让窗口消失。本版没有改动隐身逻辑**，已测到的边界记录在这里供后续定位：
  - 本机实测（Windows 11 26200 / Electron 41，跑 v1.0.3 应用本体）：隐身开启时窗口 `GetWindowDisplayAffinity` 为 `WDA_EXCLUDEFROMCAPTURE`，GDI 抓屏与系统屏幕捕获 API **两条路径**、30fps 逐帧跨越「—」隐藏 → 托盘/快捷键唤回的往返，读到的都是"窗口从捕获中消失"（与该点应用退出后的桌面基线一致），无黑帧；窗口句柄整个往返未重建。
  - `v1.0.2...v1.0.3` 里 Windows 的隐身路径一行没改，所以不是这一版的回归。
  - 黑矩形连窗口自身的透明边框一起涂黑，而应用从不绘制纯黑像素（面板深色 `22,26,34`、浅色 `246,248,251`）→ 不是本地渲染坏掉，而是捕获那侧退化成"按窗口矩形涂黑"。
  - **缺的一手数据**：看到黑块那台机器用的会议软件、共享整屏还是单个窗口、Windows 版本。没有这些数据，任何针对它的改动都是猜测。
- **默认值变了，但撤销率还没在真实会议上量过**：提前作答现在默认开，撤销率与重复计费增量要跑 3 场会才有数（诊断报告里有计数）。任何一场觉得答案开始在屏幕上跳来跳去，就关掉它。分档注入的阈值（0.55 / 0.35 / 0.30）是本机初值，`npm run kb:eval` 在本机跑不了（没绑知识库），所以是观察一周再定的默认。
- **异步 LLM 纠错是实验开关，默认关闭**：设置 → 通用 →「异步 LLM 纠错」开启后，术语相关的句子出来后会在后台让模型再纠一次（不改已有答案、不增加首字延迟），改过的气泡显示「已纠错」并可一键还原。每句可能多一次计费调用，且尚未在真实会议中验证，所以默认关闭。
- **本地术语纠错是实验开关，默认关闭**：设置 → 语音识别 →「本地术语纠错」可选「只记录」/「开启」，用术语表拼音把同音错字改回正确术语（纯本地、零延迟）。尚未在真实录音上统计误改率，所以默认关着；先选「只记录」观察，确认无误改再开。
- **流式长连接是实验开关，默认关闭**：设置 → 语音识别 →「流式会话方式」可以切到长连接（一条连接持续复用，由云端断句），成本更低，但**尚未在真实录音上做过 A/B**——它有可能把句子切碎，所以默认仍是每句重连（也就是 872 ms 的那条路径）。对比工具已就绪：`npm run latency:asr:win -- --stream-mode persistent|per-utterance`。
- **术语表在两个维度上没实测**：真实录音的转写对比、以及词表 5 / 10 / 15 / 30 个的拐点。云端是否接受 `input.context`（子业务空间）也没验。护栏是有的——`input.context` 只发给 `fun-asr`，`hotwords` 只发给本机 sidecar，两条都有单测；被丢弃时会打一行日志，不会静默。
- **Windows 上的 ASR 端到端脚本有了，但云端基线还没测**：`npm run latency:asr:win` 是本版新增的（以前只有 Linux 版），它需要你自己的 `MC_RT_KEY`；不给 Key 时会明确报错而不是给出一个假数字。测量链路本身用一个已知 400 ms 延迟的本地模拟服务验证过。
- 自动更新的**真机覆盖安装验收**（装一次、看版本号变化、看数据是否完好）在本机仍未完成：它需要真的覆盖安装一次（`nsis.oneClick: true` + 当前用户安装，所以是静默覆盖、**不会弹 UAC**），等用户放行后再做。本版已完成的是这些：
  - 真实 `npm run dist:win` 构建产出了 `latest.yml`（含 SHA-512 与大小）与包内 `resources/app-update.yml`，内容已读回核对；`app-update.yml` 里**没有** `publisherName`，因此 electron-updater 不执行 Authenticode 校验——"未签名"在代码里的真实含义就是这个，没有更多。
  - `npm run smoke:updater` 用打包后的应用真的走到了库那一层：读完 feed、发出请求、把结果如实报出来。当前报的是
    `Cannot find latest.yml in the latest release artifacts … 404`，因为线上最新那个 Release（v1.0.3）是 untagged 的、也没有 `latest.yml` 产物。这条链路要能用，需要 CI 按本版改过的发布步骤产出**带 tag、带 latest.yml** 的 Release。
  - **第一个能用上"应用内安装"的是下一个版本的安装者**：v1.0.4 装不了比自己更新的版本，而线上还没有比自己新的、带清单的 Release。所以下一次发版（v1.0.5）才是这条链路的真正验收点。
- Linux / macOS 的自动安装：本版不做，已在设置里说明。portable 自本版起不再是发布产物，但识别与提示逻辑保留——专门给还在用旧文件的人。
- 未签名、本地转写需自备 Python 环境、macOS 无安装包、阿里云国际站与 MiMo 方案为 Beta、手机显示用自签证书、读题依赖本地 OCR 或视觉模型：与之前版本相同，逐条见 [RELEASE_NOTES_v1.0.0.md](RELEASE_NOTES_v1.0.0.md)。

---

## English

### What this version does

**1. It repairs the tray update check, which v1.0.3's release process broke.** Every 检查更新 click answered `failed: no recognizable version in the response`, and the failure also burned that day's automatic-check allowance. The reader looked only at a release's `tag_name`, and v1.0.3 was published untagged, so GitHub had put `untagged-80a09d0fbd742b197601` there and the version only in the title. The tag stays the authority; the title is consulted only when the tag is not a version, and only if it parses as a plain `1.2.3`. It is never guessed and the release URL is still required to be https. Verified against the live GitHub payload: a 1.0.3 install reports "up to date", a 1.0.2 install reports "v1.0.3 available" — both used to fail.

**2. It can install the update for you — on Windows, only after two clicks, never by itself.** Settings → General gains **Offer to download and install a newer release**, off by default. With it on: a check that finds a newer release adds **Download and install v1.0.4** to the tray menu and a status strip in the overlay; the download (≈118 MiB) starts only on that click and shows real progress; when it finishes the strip asks for **Install and restart**, which opens a confirmation spelling out that the app will quit and reopen and that a transcription in progress is interrupted. Only then does the installer run. It does not download unasked, does not install unasked, and does not restart unasked — those are enforced in code with a test over a stand-in updater, because electron-updater's own defaults for `autoDownload` and `autoInstallOnAppQuit` are `true`.

Machines that cannot self-update say so instead of showing a dead button: the Linux packages, a dev run and the portable exes left over from earlier releases each get their own reason in Settings.

Unsigned builds, stated plainly: integrity comes from the SHA-512 in the install manifest, transport is https to GitHub, and there is no Authenticode to verify because there is no signing. That is also why no "mirror update source" is exposed in this version — a third-party-hosted manifest plus a same-origin checksum is one layer, not two. Users who cannot reach GitHub keep **Open download page**.

**3. It rebuilds the knowledge base, and the answers that come out of it.** The embed worker had never connected: it used `child_process`'s `process.on('message')`, but Electron's `utilityProcess` only delivers through `process.parentPort`, so `init` was never received and the worker waited silently until the client's 90 s watchdog killed it. The KB chip sat on "loading", and behind that: prepared-answer hits never fired (they go through the vector store), nor did document-library or resume/JD semantic recall, nor fact consistency. The pre-chunked curated KB kept answering through its model-free lexical channel — but only on literal overlap, so it could not connect 非极大值抑制 to NMS or disambiguate cross-domain term collisions, and it never surfaced a prepared answer. Switching to `parentPort` (the ASR worker's pattern) is what turns the vector path on for the first time, and it is the main source of this release's accuracy gain.

Answers are shorter and truer. The richness ladder used to apply only on the interview path; free ask skipped the style layer entirely, so "standard" regularly returned a detailed-length essay. All three rungs now apply in both modes, each with a hard character cap and a `max_tokens` backstop, plus two shared constraints: no source-revealing wording (知识库 / 资料 / 检索 / 召回 / "according to your project docs"), no asking the user to paste code or promising a line-by-line check, and no invented experience or figures beyond the recalled material; and when the material is relevant, its core conclusions and key terms must appear with their numbers and definitions unchanged.

A prepared answer is no longer printed verbatim above the model's text and then declared unchangeable. That combination meant a near-miss retrieval was read aloud in the user's own voice: asked "which thread pools did the 易播 project use", retrieval pulled "how many threads can a process create" (cosine 0.614, lexical overlap 0.036), and the wrong paragraph came out as fact. The hit is now reference material alongside the recalled documents, documents win on conflict, and the hit bar requires shared wording — without it, cosine must reach 0.80 (true paraphrases measure ≥0.87).

Retrieval got sharper: lexical and dense channels fused with RRF (fixing costmap↔C++ map and observer↔factory collisions), alias disambiguation lifting Hit@5 to 1.0 on the evaluation set, and anaphoric follow-ups ("它", "前者", "那…呢") expanded with the previous question for search only — the prompt still shows the original wording.

Building a KB is one click now. Settings → Knowledge gains **批量构建知识库…** (pick files or folders; chunk on `##` sections, numbered questions or paragraphs instead of a sliding window; keywords and aliases generated with your already-configured chat key; the produced index binds itself and the curated KB stays put) and **建立语义索引** (embed the bound KB once, offline afterwards, resumable across a crash; needs the local bge-m3 model, ~620 MB — lexical retrieval works without it).

Prepared Q&A pulled from a PDF is no longer truncated. A hard-wrapped PDF splits one question across two visual lines and the parser used to read only the last one, so "your prepared answer" matched fragments like "什么": on a real robotics Q&A PDF, 39 of 90 questions were under 8 characters and 81 answers had swallowed the next question's numbering. Lines are now rejoined before parsing — the same file leaves 1 fragment and 3 answers still carrying a numbered entry (those entries are statements, not questions). Files already imported keep their old records until removed and re-imported.

Tables render at last: markdown tables used to print their pipes into wrapped prose; they now become real tables, padded to the header width, wide ones scrolling sideways.

And it is faster: text-only answers no longer take the non-streaming vision detour when 视觉回答 is on (only prompts that actually carry an image do), prefix prewarm is back, free ask's system head is byte-stable across questions so the provider prefix cache starts hitting from the second question, history is clamped by a total budget that keeps the latest turn intact, and an empty completion is retried once. The cost, stated plainly: the stable prefix gained the voice and faithfulness constraints, so every provider-side prefix cache goes cold once on upgrade — after that it only moves if you change a setting.

### First token sooner, terms more accurate (on by default)

Three changes on the "he stopped talking → I see an answer" path. Each one changes a default, so each ships with the way back.

| Change | Default | Turn it off | What it costs you |
|---|---|---|---|
| **Answer early**: send the request the moment a question closes; if he keeps talking, retract and re-ask the merged question | **on** (off in v1.0.3) | Settings → General → Answer early | a wrong guess may cost one billed call (at most 2 retractions in a row; an answer already on screen is never withdrawn) |
| **Tiered knowledge-base injection**: how much retrieved material goes in, and how strongly it is worded, follows its confidence | **on** | Settings → Knowledge → Tiered injection | weak material is cut from 2000 to 600 chars, so a wrong "weak" call gives the model less to work with |
| **Domain term list**: your technical terms and abbreviations are handed to the ASR engine up front | **on** | Settings → Speech → Domain terms | too long a list lowers ordinary-word accuracy; it is cut to 15 here |

"Answer early" buys back the **fixed 1100 ms** wait: every closed sentence used to sit for 1.1 s just to confirm he had finished. Now the request goes out and is retracted if he continues. It ships on because shipping it off donated that 1.1 s for nothing. The diagnostics report gains a line — `Speculative ask: fired=… replaced=… retract=…%` — so a few meetings tell you whether the retractions are worth it.

Tiered injection fixes a specific error: before, ANY retrieved block (even one at 0.2 relevance) was introduced with 「项目、代码、数字以资料为准」 — an instruction to read noise out as fact. Weak material is now labelled as possibly relevant and is capped at 600 chars instead of 2000 — and those 2000 were **uncached** prefill, charged straight to the first token.

The term list is the only **zero-latency** accuracy knob: the engine receives it when the session opens, so nothing has to be corrected afterwards. Sources are the bound knowledge base, your imported documents, and the extra terms you type in Settings.

### Known issues and what was not tested

- **The semantic index is not ready out of the box**: the first **Build semantic index** press downloads bge-m3 (~620 MB). If it cannot download or the machine cannot run ONNX, retrieval falls back to lexical only — usable, but cross-domain collisions stay. A crash mid-way resumes rather than starting over.
- **The answer style changed and cannot be switched off separately**: 精简 and 标准 now require "explain in prose; at most 3 lines of code when unavoidable". For full snippets, pick 详细. Table rendering is a safety net only — the style directives still tell short answers not to use tables.
- **The prepared-answer bar got stricter**: without shared wording a hit needs cosine ≥ 0.80 (measured true paraphrases sit at ≥0.87). That is what stops an adjacent-but-different answer being read out; the cost is that a rare, completely reworded paraphrase can miss, in which case the model still answers, just without your prepared text.
- **Stealth (🕶) still shows as a solid black rectangle in some machines' full-screen shares instead of hiding the window. This release changes no stealth code.** Measured here (Windows 11 26200, Electron 41, the real v1.0.3 app): the window's `GetWindowDisplayAffinity` is `WDA_EXCLUDEFROMCAPTURE`, and both GDI BitBlt and the OS screen-capture API sampled it as *absent* across two hide→show round trips filmed at 30fps, matching the desktop baseline at the same pixel after the app was killed; the HWND is never recreated. Nothing in `v1.0.2...v1.0.3` touched the Windows stealth path. The slab covers the window's own transparent border too, and the app never paints pure black (panels are `22,26,34` / `246,248,251`), so the black is substituted on the capture side, not rendered locally. Missing evidence: which meeting client, full screen or single window, which Windows build, on the machine that sees it.
- **The new defaults are on, but the retraction rate has not been measured on real meetings.** Answer-early needs ~3 meetings before its retract rate and duplicate-billing delta mean anything (the counts are in the diagnostics report). If answers start visibly jumping on screen, turn it off. The tier thresholds (0.55 / 0.35 / 0.30) are initial values: `npm run kb:eval` cannot run on this profile (no knowledge base bound), so the defaults are set to be observed for a week first.
- **Async LLM correction is an experimental switch, off by default**: enable it under Settings → General → Async LLM correction and, after a term-like line arrives, the model re-checks it in the background (no change to an answer already sent, no added first-token latency); revised bubbles show “corrected” and can be reverted in one click. It may add one billed call per candidate line and is not yet validated on real meetings, so it ships off.
- **Local term correction is an experimental switch, off by default**: Settings → Speech → Local term correction offers Log only / On, using the term list's pinyin to fix homophone errors (fully local, zero latency). It has not been measured on real audio for mis-changes, so it ships off; try Log only first and turn it on once you see no mis-changes.
- **Persistent streaming is an experimental switch, off by default**: Settings → Speech → Streaming session can switch to a persistent connection (one connection reused, server-side endpointing) — cheaper, but **not yet A/B'd on real audio**; it can split sentences, so the default stays reconnect-per-sentence (the path that gives 872 ms). The comparison tool is ready: `npm run latency:asr:win -- --stream-mode persistent|per-utterance`.
- **The term list is untested in two dimensions**: transcription comparison on real audio, and the sweet spot at 5 / 10 / 15 / 30 terms. Whether a sub-workspace cloud account accepts `input.context` is also unverified. The guard rails are tested — `input.context` goes to `fun-asr` only, `hotwords` to the local sidecar only — and a dropped list prints a log line rather than vanishing silently.
- **A Windows end-to-end ASR script now exists, but the cloud baseline has not been measured.** `npm run latency:asr:win` is new in this version (Linux only, before). It needs your own `MC_RT_KEY` and fails loudly without one rather than reporting a made-up number; the measurement path itself is verified against a local mock with a known 400 ms delay.
- The **real overwrite-install acceptance** (install once, confirm the version changes and the data survives the UAC prompt) has not been run — it needs a live install on this machine. What has been verified:
  - a real `npm run dist:win` produced `latest.yml` (SHA-512 + size) and the packaged `resources/app-update.yml`, both read back; the manifest carries **no `publisherName`**, which is what "unsigned" actually means in code here — electron-updater performs no Authenticode check.
  - `npm run smoke:updater` drives the packaged app all the way into the library: it reads the feed, makes the request and reports the answer. Today that answer is `Cannot find latest.yml in the latest release artifacts … 404`, because the newest published release (v1.0.3) is untagged and carries no `latest.yml`. The path works only once CI publishes a tagged release with the manifest, which is what this version's workflow change does.
  - **the first installer of this feature is the next release's**: v1.0.4 cannot install anything newer than itself, and nothing newer exists yet. v1.0.5 is where the live round trip gets its real acceptance.
- No self-update for Linux / macOS in this version, as stated in Settings. The portable exe is no longer published at all — 2 downloads across four releases, 118 MB per release, nothing the per-user NSIS build does not already cover, and the one Windows shape electron-updater cannot install. Anyone still running one: install the NSIS build over it, settings and sessions are kept.
- Unsigned installers, local ASR needs its own Python environment, no macOS package, Alibaba Cloud International and MiMo are Beta, the phone display uses a self-signed certificate, reading questions needs local OCR or a vision model — unchanged from earlier versions; see [RELEASE_NOTES_v1.0.0.md](RELEASE_NOTES_v1.0.0.md).
