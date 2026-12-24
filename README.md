# MeetingAssistant 会议助手

[![CI](https://github.com/lakaka2970/MeetingAssistant-main/actions/workflows/ci.yml/badge.svg)](https://github.com/lakaka2970/MeetingAssistant-main/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

> 实时会议 / 面试助手：一边流式转写对方的话，一边用 AI 生成你可以**照着念**的第一人称回答。
> Windows / macOS / Linux · 本地优先 · BYOK（自带 Key，没有账号系统、没有中间服务器）

Real-time meeting/interview assistant for Windows, macOS and Linux: streaming ASR captions of the other
party plus first-person AI answers you can read aloud. Local-first, bring-your-own-key, no bot joins
your meeting — it just listens to your system audio. 中文文档为主，English summary at the bottom。

> 📄 本文档有可离线分发的 PDF 版本：[README.pdf](README.pdf)（排版同上，适合打印或投屏阅读）。

---

## ✨ 核心功能

- **实时流式转写**：通过系统回环音频采集对方声音，**不碰会议软件**——Teams、Zoom、飞书、腾讯会议、任意视频都能用，不需要机器人入会、不需要抓包。
- **第一人称 AI 回答**：在对方任意一句上点 **⚡答**，提词卡流式生成可直接照着念的回答；打开 **持续答** 后，只有真的在提问才会自动触发——明显的寒暄与流程安排（「把这个链接发我一下」）由本地启发式免费挡掉，拿不准的一句才花一次极小的分类调用判断，判定超时或失败一律回退成"照答"。
- **📝 做题模式（在线测评/笔试）**：标题栏 **⋯ → 做题** 打开一个**小窗悬浮面板**，它对录屏 / 共享 / 截图不可见（强制开启，无开关）。框选屏幕上的题目 → 读题 → **先查你本机的题库**：命中就直接把库里的答案和字母亮出来（**约 1ms，完全离线**），没命中才交给 AI，AI 也不确定时再按你的开关联网检索。四种题型各自绑定不同目录、各有答法：
  - **行测/申论**、**代码/技术**：绑定本地题库目录（递归读取 `.md/.txt/.json/.csv/.pdf`）。真题包常见的**「题目卷 + 答案卷」成对 PDF**（`…-学生版.pdf` / `…-答案版.pdf`，答案卷里是 `N.【答案】D。解析：…` 或 `1~5 BACDB`）会按 **(节, 题号)** 自动配对——**两卷的节名对不上时宁可不配**，绝不把英语的答案配到数量关系上；屏幕把选项打乱时，答案按**选项文字重新锚定**回字母。
  - **性格/心理测评**：先按"招聘方看重什么"生成一份**固定人设**（可用网络检索生成，也可手填），随后整场测评都照这份人设作答，并显式规避"全部非常符合"这类会触发装好/测谎校验的答法，反向表述的题自动把方向调转。
  - **精度优先的取舍**：只有「原题级命中 + 客观题 + 能锚定到屏幕选项」才会免模型直答；相近题会同时列出来让你确认；库里没有的题一律走 AI（并按需联网），不会硬凑一个答案。成堆下载来的题库必然互相重复：同一道题自动合并（保留解析最全的那份），**不同文件答案互相矛盾的题会被标成“答案不一致”而不是猜一个**；题干只是一句通用指令（如图形推理的「选择最合适的一项填入问号处」）时也不直答——真正的题在图里，文字认不出来。
  - **可以只绑一个总目录**：四个题型都指向同一个 `题库` 根目录也可以（本机是纯字面索引，多出的内容只会让候选变多，不影响命中速度）。代价是别的题型里的长篇资料可能作为「相近题」被列出来让你确认——它们永远不会被当成原题直接作答。
  - **读屏有两条路**：装 `npm i tesseract.js`（约 2MB 语言包，全离线）则截图先在本机识别文字，读不到题再交给视觉模型；没装就需要一个**支持图片的 API Key**（Gemini / 智谱 / Groq / 百炼 / MiMo / Ollama 等）。两者都没有时框选会直接说明缺什么，此时可用「题库自检」右侧的 **作答这题**：把题干粘贴进去，同样走 题库 → AI → 网络 的完整链路。
- **提词主视图 + 转录气泡**：左栏是一条**转录导轨**——每句一个**聊天气泡**、说话人分色、整句在泡内换行，实时_partial_ 钉在底部；**⧉ 复制 / 译 / ⚡答** 在悬停（或键盘 Tab 聚焦）到那句时才出现。导轨右缘的细条可**拖拽调宽**（10%–50%，默认 16%，重启保留）；点右上角 **⤢** 才展开完整转录面板（框选提问、清屏在那里），**点泡泡本身不会放大**。提词卡的历史回答收成一行「历史回答 · N」，▸ 展开 / ▾ 收起，**默认收起**并把空间留给当前回答（状态重启保留）。
- **🎚 回答风格（会议中随时改）**：标题栏 🎚 一次弹出**内容量**（精简 15-25 秒 / 标准 30-60 秒 / 详尽 90-150 秒）、**专业度**（口语 / 职场 / 技术）与**应答人设**三组选择，改完**下一条回答就生效**。默认「标准 + 职场」。各档位带**硬字数上限**（精简 ≤150 / 标准 ≤400 / 详尽 ≤800 字）与 `max_tokens` 兜底，标准档不会漂移成详尽级长文；自由提问也受同一档位约束。
- **◐ 面板透明度（会中随手拖）**：主窗口本身是透明覆盖层，挡住背后内容时把背景拖透一点就行——标题栏 **◐** 或 设置 → 通用 里的滑块，范围 30%–100%。**只有背景变透，文字、图标和按钮保持原有清晰度**。◐ 里拖动**即时生效**、松手即记住；设置里那条改完需点保存。**默认 100%，升级后观感与上一版完全相同**。
- **应答人设库与提示词进阶**：设置 → 通用 → 高级设置 → **应答人设库** 里预先写好最多 12 套「我是谁、我怎么说话」（可点**从简历/JD 生成初稿**，草稿要你确认保存），会前用 🎚 选一套；同处的 **提示词进阶** 直接编辑系统提示词的三层（基础人设模板 / 回答风格指令 / 自定义追加指令），灰字即内置原文、留空即用，并给出**最终拼接预览**的字数。这些层都落在**可缓存的稳定前缀**上：什么都不设置时，发给模型的提示词与上一版**逐字节相同**。
- **右下角延迟 HUD**：状态栏右侧显示「话落→出字」端到端延迟（末条 / p50 / p95）、首字延迟与推理耗时；悬停每项都有解释，用于判断慢在防抖门控、检索还是模型本身。
- **手机显示（局域网）**：设置里打开 **手机显示** 后，本机变成一个只在局域网里说话的网页服务，**手机浏览器扫码即看**——左边实时转写、上面大字显示当前答案（流式逐字、公式照常排版）。它挂在主进程的事件源上，**不经过界面窗口**，所以电脑这边可以彻底隐身、不开任何窗口，屏幕上没有任何东西会被共享或拍到。同时它也接管「**后台截屏答题**」：按下截屏热键 → 拍屏 → 读题 → **先查本机题库** → 答案直接出现在手机上，全程不用回头看电脑。延迟在这条链路上是显式量：手机上每次 ping/pong 校准两机时钟差后显示真实端到端毫秒数，设置面板显示线路延迟与「因手机跟不上而丢弃」的计数。
  - 配对走「**6 位配对码 → 长期令牌**」：配对码**只显示在这台电脑上**，绝不回传给发起请求的设备，所以同一局域网里别人无法自助连进来；令牌存在手机本地，之后免配对直连。
  - **在手机上实时改设置**：连上后手机页面顶部多出一条 **控制** 栏——远程开关**转录**与**持续答**、切换**回答内容量 / 专业度**、**输入问题**（纯文本）、回看本次会议**历史回答**。**颜色即电脑真实状态，点了不等于生效**（1.5 秒没等到回状态标「未确认」），电脑侧不弹任何提示。默认开启，可在 设置 → 通用 → 手机显示 → **允许手机远程控制** 整体关掉或按八项逐个授权。
  - 默认 HTTPS（自签证书）：一是加密局域网这一段，二是手机浏览器的 **屏幕常亮 API 只在安全上下文存在**，明文 http 下手机亮到一半就息屏。手机首次访问会提示证书不受信任——**只有报 `ERR_CERT_AUTHORITY_INVALID` 时**才有「高级 → 继续前往」可点；连接窗里备了一颗 **「改用 HTTP」** 按钮，专治那些不提供绕过入口的安卓浏览器（代价是手机不能保持常亮，按钮旁写明了）。也可以下载 `/server.crt` 装进信任列表彻底消除警告。自签证书**挡得住被动嗅探，挡不住主动中间人**，仅限可信局域网。
  - **Windows 防火墙**：第一次监听端口时系统会弹窗，请允许「专用网络」；拒绝后手机会一直连不上而电脑侧毫无异常。
- **回答可控**：标题栏那颗 **中 / EN** 切换回答语言；**👁** 在纯文本大模型与视觉模型（可**截图提问**）之间切换。
- **公式与排版正常显示**：回答里的 `$…$` / `$$…$$` / `\(…\)` / `\[…\]` 由 KaTeX 排版（含 `$ … $` 这种两端带空格的写法），`**加粗**`、`*斜体*`、`` `代码` ``、`### 小标题` 也直接渲染，不再把 markdown 原样吐在屏幕上。
- **贴合你的阅历**：提词卡上 **📄简历 / 📋JD** 导入资料（`.md/.txt/.docx/.pdf/.pptx`），本地解析、本地建立索引，只在提问时作为上下文发给大模型——资料本身不离开你的电脑。不同面试是不同的会话，各自绑定自己的资料与答案库。
- **导入看得见进度、失败有原因**：设置 → 知识库 有 **导入文件…**（可多选）与 **导入文件夹…** 两颗按钮，导入过程按文件实时上报（`导入中 12/37…`），每个文件一行结果：已入库 / 未变化 / 已跳过 / 失败，并写明原因（格式不支持、抽不出文字=扫描版或图片型 PDF、解析失败、索引未就绪未写入、文件超过 50 MB 未读取）。**重复导入内容没变的文件会被跳过**（先比 mtime+大小，再比正文哈希），不再是全量重建。
- **导入后自动做「节摘要」**：每份入库文档按节切开（PPTX 按幻灯片、带标题的按标题、其余按长度），每节存一条**抽取式**短摘要进索引——用来回答"这套方案的评测方法是什么"这类跨节、文档级的问题（这类问题在 300 字的语块里永远匹配不到）。每篇最多 40 节、单次检索最多带 2 条，避免摘要挤掉原文；**全在本机、不调模型、零费用**。PPTX 的**演讲备注与表格**也会被抽取。
- **回答默认不再请求「思考」**：`设置 → 模型 → 思考强度` 的默认值是**关闭**，即支持思考模式的模型不再在你没要求时偷偷推理（首字延迟与 token 都要付钱）。想要思考回答就在下拉框选 低 / 中 / 高；选「跟随默认」则完全不发送思考参数。
- **提前准备的答案优先亮出来**：资料或笔记里写成 `问：… 答：…` / `Q: … A: …` / `【问题】…【回答】…` 的段落会被自动识别成问答对并按「问题」建索引。面试官的问题命中时，提词卡**先原样显示你准备的答案**（本地检索，几十毫秒内可见），再由 AI 在其基础上充实成可以直接念的完整回答——这条路径完全离线。
- **知识库没有答案才联网**：只有本地知识库毫无命中时，才会把问题发给你自己配置的搜索引擎（Tavily / Brave / SerpAPI，BYOK，默认关闭），检索结果作为回答依据并附上来源；一次检索最多等 2.5 秒，超时即放弃、绝不影响出词。
- **会话可删除**：提词卡上 🗑 删除整场对话（对话、转录、已索引的简历/JD 与其准备答案一并清除，有二次确认）。
- **本地优先**：默认语音识别是本地 FunASR，音频**不出本机**；云端方案（阿里云百炼等）只在你自己配置后才会发送音频。
- **隐身模式**：标题栏 **🕶** 让窗口对录屏 / 屏幕共享 / 截图不可见（Windows 有效，macOS 尽力而为），窗口默认也不出现在任务栏——隐藏后用快捷键（默认 `Control+B`）或系统托盘找回。
- **BYOK 隐私边界**：API Key 用系统加密存储在本机；没有账号、没有服务器、不代收任何费用，费用直接付给服务商。
- **为普通用户设计**：首次启动 5 步配置向导（含方案卡片、图文 Key 教程、声音检测、**真实连接测试**，14 个统一错误代码）；状态栏芯片一眼看清转写 / AI / 声音是否可用；诊断报告不含 Key、转写与简历内容，可直接贴进 issue。
- **中英双语界面**：向导里选择语言，应用启动即用该语言；系统托盘提供「开始 / 停止转写 / 新建会话 / 设置 / 服务状态 / 帮助与教程 / 检查更新 / 退出」。

## 🧭 界面速查：标题栏从左到右

第一次打开应用，看着标题栏一排符号不知道按哪个很正常。它们其实分三组：**左组管采集**（要不要开始听）、
**中组管回答**（答什么、答多长、答给谁看）、**右组是入口**（知识库、设置，其余功能都收在 `⋯` 里）。

| 看到的 | 做什么 | 什么时候用 |
|---|---|---|
| **▶ 开始** / **● 停止** | 采集 / 停止电脑正在播放的系统声音（不是麦克风） | 想开始或结束出字幕，只有这一颗 |
| 输入设备下拉（改用输入采集或 macOS 时才出现） | 选「对方声音」从哪个设备进来 | macOS 要选 BlackHole 等虚拟设备，否则听不到系统声音 |
| **单屏 ｜ 双屏·N** | 答案显示在这台电脑的悬浮窗，还是局域网里的手机；`·N` 是当前在线手机数 | 想把手机当第二屏、电脑上不留窗口 → 双屏 |
| **⚡** | 持续答：像提问的句子自动出一条回答 | 不想每句手点，就点亮它 |
| **👁** | 回答用**纯文本**大模型还是**视觉**模型（可截图提问） | 要把屏幕上的东西给 AI 看时切到视觉 |
| **中 / EN** | AI 回答用中文还是英文 | 面试语言切换，点一下即可 |
| **🎤** | 另开一路，单独转写你自己的发言 | 需要双方都留记录时；建议戴耳机，避免扬声器回声被二次采集 |
| **🕶** | 隐身：窗口对录屏 / 共享 / 截图不可见 | 共享整屏或录制时不想拍到提词窗 |
| **🎚** | 回答风格三组：内容量 × 专业度 × 应答人设 | 会中嫌答得太长、太书面、不像你——改完下一条就生效 |
| **◐** | 面板透明度 30%–100%（只淡背景，文字与图标不变淡） | 提词窗挡住背后的资料时拖一下 |
| **📚** | 直接打开知识库面板（等同 设置 → 知识库） | 批量导入资料、查看逐文件导入结果 |
| **⚙** | 设置中心 | 服务商与 Key、语音识别、手机显示、高级提示词 |
| **⋯** | 溢出菜单：**延迟 HUD** 开关 · **做题** · **诊断信息** · **帮助与教程** · **重新运行配置向导** | 找不常用的功能，先来这颗 |
| **—** | 隐藏窗口（本来也不进任务栏） | 按 `Control+B` 或点托盘图标找回 |
| **✕** | 退出应用 | — |

标题栏之外只有两块：**左侧转录导轨**（对方说了什么）与**右侧提词卡**（你可以怎么答）。导轨里每个泡泡
**悬停**（或 Tab 聚焦）时才浮出 **⧉ 复制 / 译 / ⚡答**，右上角 **⤢** 才展开整屏转录面板，右缘那根细条
拖拽可调宽（10%–50%，重启保留）；提词卡上是 **📄简历 / 📋JD / 🗑** 与一行可折叠的 **历史回答 · N**。

## 🚀 照这个顺序点：四场典型用法

看完功能清单还是不知道从哪下手的话，对号入座即可——每一步都用上面速查表里的按钮。

**A. 只要实时字幕（开会 / 看视频 / 听播客）**

1. 让电脑播放有人说话的内容 → 点 **▶ 开始**。
2. 导轨开始逐句出泡泡；嫌窄就拖右缘细条，想看全貌点 **⤢**。
3. 完事点 **● 停止**。除了一次 Key 配置，这条路不需要任何设置（默认本地 FunASR，音频不出本机）。

**B. 面试 / 洽谈，要 AI 帮你答**

1. 提词卡 **📄简历**、**📋JD** 导入资料（一份 PDF 也可直接 **📚 → 导入文件…**），解析与索引全在本机完成。
2. （可选）点 **🎚** 定内容量与应答人设——怕念不完就选「精简」。
3. 点 **▶ 开始**，然后在对方那句泡泡上点 **⚡答**；不想手点就点亮 **⚡** 持续答。
4. 回答在提词卡流式出现，照着念；点 **历史回答 · N** 回看旧的，**回到最新** 继续跟流。
5. 不想把提词窗拍进共享里 → 点 **🕶**；挡住背后资料 → 拖 **◐**。
6. 换下一场面试：托盘「新建会话」（资料与答案库按会话隔离），**🗑** 一次删干净。

**C. 在线测评 / 笔试（行测、代码题、性格测评）**

1. 点 **⋯ → 做题**，打开小窗（它强制对录屏不可见，没有开关可关）。
2. 先选**题型**，用 **绑定目录** 指给它一个本机题库目录（四个题型各绑各的，也可以都指向同一个总目录）。
3. 在屏幕上**拖框**选中题目 → 读题 → **先查本机题库**（命中约 1ms、完全离线），没命中才交给 AI，AI 不确定时再按需联网。
4. 不想拖框：`Ctrl+Shift+S` 整屏截屏答题 · `Ctrl+Alt+A` 答最新一句 · `Ctrl+Alt+S` 框选截屏。
5. 没有视觉模型也没装本地 OCR 时，用小窗里的 **作答这题** 把题干粘进去，走的是同一条链路。

**D. 把手机当第二屏（电脑屏幕上什么都不显示）**

1. 手机与电脑连**同一个 Wi-Fi**（手机别开移动数据兜底）。
2. 点标题栏 **双屏** —— 连接窗弹出：大二维码 + 只在电脑上显示的 **6 位配对码**。
3. 手机相机扫码（手动输地址也行）→ 手机上请求配对 → 回电脑看那 6 位码输进去。
4. 手机上点一次 **常亮**；连上后连接窗自动收起、主窗隐藏并强制隐身。
5. 点 **▶ 开始**，转写与大字答案开始推送到手机。手机页面顶部的 **控制** 栏可以在手机上开关转录与持续答、改内容量 / 专业度、输入问题、回看本场历史回答。
6. 想完全不回头看电脑截屏答题：连接窗里勾上 **截屏热键只送手机**，之后按 `Ctrl+Shift+S` 即可（拍屏 → 读题 → 查本机题库 → 答案直出手机）。

## 🖥️ 界面与操作详解

主界面就三块：**标题栏**（开关与模式）、左侧**转录导轨**（对方说了什么）、右侧**提词卡**（你可以怎么答）。
下面是每个功能从点击到出结果的完整操作路径。

### 1. 实时转写：开始 / 停止 / 调宽 / 展开

1. 让电脑播放有人说话的内容（会议、视频、播客都行）——采集的是**系统回环音频**，不需要麦克风、不需要会议软件配合。
2. 点标题栏 **▶ 开始**，转录导轨开始逐句出字（每句一个**聊天气泡**，说话人分色、整句在泡内换行，实时识别中的半句钉在底部显示 `_partial`）。
3. 点标题栏 **● 停止**（或托盘菜单「停止转写」）结束采集。
4. 导轨右缘有一根细条，**按住拖拽**即可调宽（10%–50%，默认 16%，重启后保留）。
5. 鼠标**悬停**（或键盘 Tab 聚焦）到某个泡泡上，右下角浮出 **⧉ 复制 / 译 / ⚡答** 三个按钮——点 ⚡答 就地为这句生成回答，点 ⧉ 把原文送进剪贴板，点 译 在该句下面内联显示对照译文（译文不进对话上下文）。
6. 想看整屏的完整转录面板（框选提问、清屏都在里面）：点导轨右上角的 **⤢**，面板以覆盖层弹出，点 **✕** 回到导轨。**点泡泡本身不会放大**，布局也不会被顶掉。
7. 想把自己的发言也单独转写：点标题栏 **🎤**（建议戴耳机，避免扬声器回声被二次采集）。

### 2. AI 回答：⚡答 / 持续答 / 回答语言 / 双通道

- **手动答**：把鼠标移到（或 Tab 聚焦到）导轨里对方那个泡泡上，点浮出的 **⚡答**，提词卡流式生成一段第一人称、可直接照着念的回答；整屏转录面板（⤢）里也照样能逐句作答。
- **持续答**：点亮标题栏 **⚡**，AI 自动接话。门控是三层：明显的寒暄与流程安排（「把这个链接发我一下」）由本地启发式免费挡掉；拿不准的一句才花一次极小的分类调用判断；**判定超时或失败一律回退成「照答」**，宁可多答不漏答。
- **🎚 回答风格**：标题栏 **🎚** 一次弹出三组选择——**内容量**（精简 / 标准 / 详尽）、**专业度**（口语 / 职场 / 技术）、**应答人设**。改完**下一条回答就生效**，不用重启、不用回设置页。每档都标了念完要多久（约 15-25 / 30-60 / 90-150 秒），默认「标准 + 职场」。人设先在 设置 → 通用 → 高级设置 → **应答人设库** 写好（或点 **从简历/JD 生成初稿**，草稿填进输入框、你改完点保存才生效），再回这里启用。
- **思考强度**：默认**关闭**——回答不该为你看不见的推理付首字延迟和 token。要开：设置 → 模型 → **思考强度** 选 低 / 中 / 高（只对支持思考模式的模型出现）；**跟随默认** 表示一个思考参数都不发。
- **历史回答可折叠**：提词卡上方一行 **历史回答 · N**，▸ 展开回看、▾ 收起把纵向空间留给当前回答；默认收起，展开与否重启后保留。点任一旧回答即进入**回看模式**（顶部提示「正在回看旧回答」），点 **回到最新** 继续跟流。
- **回答语言**：点标题栏那颗 **中 / EN** 切换（悬停提示「AI 回答语言」）。此外，在任意一句上选择「翻译」可把该句转录内联翻译成另一语言。
- **文本 / 视觉双通道**：点标题栏 **👁** 切换回答用的模型（悬停提示「纯文本 ⇄ 多模态」）。多模态下可以**截图提问**（把屏幕上的内容作为图片发给视觉模型）。
- **删除会话**：提词卡 **🗑** 一次删掉整场对话（对话、转录、该会话已索引的简历/JD 与准备答案全部清除），有二次确认。不同面试建不同会话（托盘「新建会话」），资料与答案库按会话隔离。

### 3. 简历 / JD 知识库：导入 → 准备答案 → 命中

1. 提词卡上点 **📄简历** 或 **📋JD**，选本地文件（`.md/.txt/.docx/.pdf/.pptx`）。解析与索引**全部在本机**完成，资料本身不出电脑，只有在提问时才作为上下文发给你配置的大模型。
2. **批量资料走知识库面板**：点标题栏 **📚**（等同 设置 → 知识库）——**导入文件…**（一次可多选，一份 PDF 不必为它建目录）与 **导入文件夹…**（递归，跳过隐藏文件与不支持的扩展名）。只接受 `.md/.markdown/.txt/.docx/.pdf/.pptx`；面板下方常驻提示「旧版 .doc / .ppt 请先转成 .docx / .pptx」——那类 97-2003 老格式没有可靠的纯 JS 解析器，选了也会被记成 `格式不支持` 跳过，而不是把乱码写进索引。
3. **导入过程看得见**：按文件实时上报进度（`导入中 12/37…`），每个文件一行结果——**已入库 / 未变化 / 已跳过 / 失败**，原因写明白：`格式不支持`、`抽不出文字（扫描版/图片型）`、`解析失败`（悬停看原始错误）、`索引未就绪，未写入`、`文件超过 50 MB，未读取`（超过上限的文件只按 stat 判断，一个字节都不读）。**重复导入内容没变的文件直接跳过**（先比 mtime+大小，再比正文哈希），不解析、不重新嵌入、不动索引。
4. **导入后自动做本地节摘要**：每份入库文档切成节（PPTX 按幻灯片、带标题的按标题层级、其余按长度分组），每节存一条**抽取式**短摘要进索引——用来回答"这套方案的评测方法是什么"这类**跨节、文档级**问题（300 字的语块永远匹配不到它们）。每篇最多 40 节、单次检索最多带 2 条摘要，避免摘要挤掉原文；**全在本机完成、不调用模型、零费用**。PPTX 的**演讲备注与表格**同样会被抽取，写在备注里的答案能被检索到。
5. **准备答案优先亮出**：资料或笔记里写成 `问：… 答：…` / `Q: … A: …` / `【问题】…【回答】…` 的段落会被自动识别成问答对、按「问题」建索引。面试官的问题命中时，提词卡**先原样显示你准备的答案**（本地检索，几十毫秒），再由 AI 在其基础上充实成可以直接念的完整回答——这条路径完全离线、不花一次网络请求。
6. **联网兜底**：只有本地知识库毫无命中时，才会把问题发给你配置的搜索引擎（设置 → 视觉与搜索 → 网络检索兜底：Tavily / Brave / SerpAPI，各自带免费额度，默认关闭）。一次检索最多等 **2.5 秒**，超时即放弃、绝不影响出词；检索结果作为回答依据并附上来源。
7. 想先看看某个目录能被识别出多少条准备答案：`npm run qa:inventory -- <目录>`（干跑，不调模型）。

### 3.5 预切分知识库与语义融合（准确性优先）

普通导入用 300 字滑窗切块，会切断问答表格与公式。对**已经按小节/题号切好**的资料，走一条更准的通道：

1. **已分块知识库（词法通道，零模型）**：设置 → 知识库 → **选择知识库目录**，指向含 `991_index.jsonl` 的目录。本应用**直接采用它的分块与元数据**，不重切——按作者边界切开的块保留了问答表格与公式，实测召回准确率明显高于滑窗。检索走词法通道（BM25 + 术语别名扩展 + 意图加权），**不需要下载任何嵌入模型**，单次约 0.3ms。问原理优先「通用基础层」、问"我的项目/怎么做的"优先「个人资产层」。
2. **一键批量构建（自动切分 + LLM 关键词）**：没有现成索引时点 **批量构建知识库…**，多选文件或文件夹（`.md/.txt/.docx/.pdf/.pptx`）→ 软件自动提取文本、按 `##` 小节 / 编号题号结构化切分（无结构时按段落兜底）→ 用**你已配置的对话 Key** 调 LLM 为每篇生成检索关键词与中英别名（每篇一次调用、最多 30 篇，失败自动降级为纯切分）→ 产出 `991_index.jsonl` 并**自动绑定**。全程按阶段推送进度（提取切分 / LLM 关键词 / 写入索引）。**无需嵌入模型、无需额外 Key**；构建后仍可用「选择知识库目录」切回原有库。
3. **建立语义索引（词法 + 语义融合）**：词法通道会被跨域同形词撞车（`costmap` 的 map 撞 C++ `map`、"观察者模式"撞"工厂模式"）。点 **建立语义索引（提升准确性）** 用本地 BGE-M3 把已绑定知识库逐块向量化（一次性，之后离线），检索改为**词法 + 稠密语义 RRF 融合**，由语义相似度消歧。灌库**崩溃自愈**：本地 ONNX 会话偶发陷阱（exit 133）时自动重启 worker 续传，逐块二分定位并跳过个别"毒块"（词法通道仍覆盖它们），每批落盘、跨重启可续。
4. **回答准确性硬约束**（提示词层，两种模式共用）：
   - **忠实度**——召回材料相关时，回答须覆盖其**核心结论与关键术语**，材料中的数字、口径、机制不得改写或省略；
   - **真实性**——不得编造材料之外的公司、项目、数字、指标，通用知识须准确，无把握给稳妥说法而非臆测；
   - **口吻**——以本人已掌握的知识直接作答，禁止"知识库/资料/检索/依据你项目资料"等来源性措辞，禁止请对方贴代码、承诺逐行核对、说"需要查代码"，不确定细节直接省略；
   - **篇幅**——内容量档位（精简/标准/详尽）带硬字数上限与 `max_tokens` 兜底，标准档不再漂移成详尽级长文；
   - **追问韧性**——历史按总预算保留最近完整轮（追问的上文不被裁掉），短追问/指代句（"那…呢？/它…"）自动拼接上一问做检索扩展（仅检索用，提示词仍显示原问）。
5. **可复现评估**：`python3 tools/build-interview-kb.py [输出目录]` 从面经 PDF + ROS 笔记重建索引（保留作者边界、清水印、附别名表与黄金题集）；`npx vite-node tools/kb-eval.ts -- "<知识库根>"` 测召回（Hit@5 / MRR / 关键词覆盖）；`npx vite-node tools/auto-kb-check.ts -- <文件或目录>` 无头验证自动构建流水线。

### 4. 做题模式（在线测评 / 笔试）

1. 点标题栏 **⋯ → 做题**，打开一个**小窗悬浮面板**——它对录屏 / 共享 / 截图强制不可见，没有开关可关。
2. 四个题型各绑定一个本地目录（设置内指定），先选对题型再开始：

| 题型 | 绑定内容 | 答法 |
|---|---|---|
| 行测 / 申论 | `.md/.txt/.json/.csv/.pdf` 题库目录 | 原题命中直接给库里的答案与字母（≈1ms、离线）；真题包「学生版 + 答案版」成对 PDF 按 (节, 题号) 自动配对，节名对不上宁可不配 |
| 代码 / 技术 | 同上 | 同上；屏幕把选项打乱时，答案按选项文字重新锚定回字母 |
| 性格 / 心理测评 | 一份**固定人设**（可联网生成也可手填） | 整场照人设作答；显式规避「全部非常符合」这类触发装好/测谎校验的答法；反向表述自动调转方向 |
| 其他 | 任意目录 | 同行测链路 |

3. **框选答题**：在小窗里拖框选中屏幕上的题目区域 → 读题（装了 `tesseract.js` 先本机 OCR，读不到再交视觉模型；两者都没有会直接说明缺什么）→ **先查本机题库**，命中即答；没命中才交 AI，AI 不确定时再按需联网。
4. 快捷键：`Ctrl+Shift+S` 整屏截屏答题 · `Ctrl+Alt+A` 答最新一句 · `Ctrl+Alt+S` 框选截屏答题。
5. 精度底线：只有「原题级命中 + 客观题 + 能锚定到屏幕选项」才免模型直答；相近题只列出来让你确认；题库里答案互相矛盾的题会标成「答案不一致」而不是猜一个；纯图形题（题干只是「选择最合适的一项」）不直答。
6. 没有视觉模型也没有 OCR 时：用小窗里 **作答这题**——把题干粘进去，同样走 题库 → AI → 网络 的完整链路。
7. 干跑验证题库：`npm run exam:selftest -- <题库目录> [题目…]`。

### 5. 手机显示（双屏提词）

完整 7 步配对流程见下文 **「📱 单屏 / 双屏」**；这里补充操作细节：

- **入口**：标题栏 **双屏** 分段控件，或 设置 → 通用 → 手机显示 → 打开连接窗口。进入双屏时**自动打开持续答**，主窗自动隐藏并强制隐身。
- **手机上看到什么**：左边实时转写流，上方大字显示当前答案（流式逐字、公式照常排版）。每次 ping/pong 校准两机时钟差，所以手机上打印的毫秒数是真实端到端延迟；设置面板另有线路延迟与「因手机跟不上而丢弃」计数。
- **在手机上实时改设置**：连上后手机页面顶部多出一条 **控制** 栏——远程开/关 **转录** 与 **持续答**、切换 **回答内容量 / 专业度**、**输入问题**、回看本次会议 **历史回答**。颜色即桌面真实状态，点了不等于生效（1.5 秒内没等到桌面回状态就标「未确认」），且**电脑侧不弹任何提示**。授权见 设置 → 通用 → 手机显示 → **允许手机远程控制**（默认开启，含八项逐项开关）。详见下文「在手机上实时改设置」。
- **免看电脑截屏答题**：连接窗口勾选 **「截屏热键只送手机」** 后按 `Ctrl+Shift+S` 或 `Ctrl+Alt+S`——拍屏、读题、查题库、答案直出手机，电脑这边不弹任何窗。不勾选时 `Ctrl+Alt+S` 恢复常规行为（弹做题小窗等你拖框）。
- **常亮**：手机上必须点一次 **「常亮」**（浏览器规定须用户点击才允许保持亮屏），且只在 https 下可用——这就是默认自签 HTTPS 的第二个理由。
- **证书**：想彻底消除警告，可从 `/server.crt` 下载证书装进手机信任列表。自签证书挡得住被动嗅探，挡不住主动中间人，**仅限可信局域网**。
- **隐私边界**：只有你主动开启后才监听端口；数据只在电脑与手机间直连，不经任何第三方；关开关即停。默认端口 **18765**。

### 6. 隐身、快捷键与托盘找回

- **隐身**（标题栏 **🕶**）：窗口对录屏 / 屏幕共享 / 截图不可见（Windows 有效，macOS 尽力而为）。
- 主窗默认**不出现在任务栏**。点 **—** 隐藏后，找回窗口两条路：
  1. 按呼出快捷键（默认 `Control+B`，设置 → 通用 可改）；
  2. 点系统托盘 MeetingAssistant 图标（或右键菜单「显示窗口」）。第一次隐藏时有一次气泡提示。
- 托盘菜单全集：**开始 / 停止转写、新建会话、设置、服务状态、帮助与教程、检查更新、退出**。

### 7. 延迟 HUD：慢在哪一步，一眼看出

状态栏右侧常驻显示：**「话落→出字」端到端延迟**（末条 / p50 / p95）、**首字延迟**（LLM 第一个字）、**推理耗时**。鼠标悬停每一项都有解释。用途：判断慢在防抖门控、检索还是模型本身——p50 高是普遍慢，末条飙高是偶发卡顿。不想一直看着：标题栏 **⋯ → 延迟 HUD** 关掉。

### 8. 状态芯片、诊断报告与向导重开

- 状态栏芯片一眼看清**转写 / AI / 声音**是否可用，无需打开设置。
- 出问题先查应用内 **帮助与教程**（托盘或 设置 → 帮助与教程，离线可读），再查 [TROUBLESHOOTING.zh-CN.md](docs/user/TROUBLESHOOTING.zh-CN.md) 的 14 个错误代码表。
- 要提 issue：设置 → 通用 → **诊断信息**（或标题栏 `⋯` 菜单）生成报告——不含 Key、转写与简历内容，仅复制到剪贴板、不落盘。
- 配置向导随时重开：**⚙ 设置 → 重新运行配置向导**（主窗口保持运行，不会退出应用）。

### 9. 回答风格、应答人设与提示词进阶

会议中要改的是"怎么说"，不是"重配一遍模型"。三条入口各有分工：

- **标题栏 🎚 回答风格**（会中随手改）：三组选择——**内容量**（精简 / 标准 / 详尽）、**专业度**（口语 / 职场 / 技术）、**应答人设**。点一下即刻生效，**下一条回答就用新的**，不需要重启也不需要进设置页保存。每档标了念完要多久（约 15-25 / 30-60 / 90-150 秒）。默认「标准 + 职场」，与上一版的输出长度一致。
- **设置 → 通用 → 高级设置 → 应答人设库**：最多 12 套第一人称人设（每套正文 ≤ 2000 字），写"我是谁、我怎么说话、答题习惯"。两种写法：
  1. **手写**——自己填名称与正文，保存后用 🎚 启用；
  2. **从简历/JD 生成初稿**——先在提词卡上导入简历或 JD，点这颗按钮，模型按你的真实经历起草（约 10-30 秒），**初稿只是填进输入框，你改完点保存才入库**。
  人设只影响口吻、立场与详略，它不会替你编造简历里没有的经历；不启用任何人设即回到内置提词器口吻。
- **设置 → 通用 → 高级设置 → 提示词进阶**（这颗按钮直接打开编辑面板，不必逐层翻）：直接编辑系统提示词的三层——**基础人设模板** / **回答风格指令** / **自定义追加指令**。规则很简单：**输入框留空 = 用内置原文**，框里的灰字就是内置内容本身；每层可单独「恢复默认」，也可「全部恢复默认」。下面的**最终拼接预览**（只读）显示这一次真正发给模型的前缀全文与字数——注意它取当前会话的简历/JD/笔记，所以换一场会话字数就会变。
- **为什么这些改动不影响缓存**：以上所有层都拼在**稳定前缀**上（每次请求逐字节相同的部分），风格/人设变化只在该档位变化时改变字节；**装了新版本什么都不设置时，前缀与上一版逐字节相同**（有测试钉住），升级不会让既有回答风格漂移。
- **思考强度**：在 设置 → 模型，默认 **关闭**。支持思考模式的模型不再在你没要求时偷偷推理（那会同时抬高首字延迟与 token 费用）；要开就选 低 / 中 / 高，选 **跟随默认** 则一个思考参数都不发。手机端目前**不能**远程切换思考强度，只能远程切内容量与专业度。

### 10. 面板透明度（◐）

共享屏幕、投屏、或者把窗口盖在别的资料上时，主窗口的背景会挡住后面的东西。主窗口本身是**无边框透明覆盖层**，遮挡只来自那一层背景色，所以这颗滑块调的就是它。

- **入口两处**：标题栏 **◐**（会中随手用，拖动即时生效、**松手才记住**）；设置 → 通用 → **面板不透明度**（走保存流程，点保存后生效）。
- **只淡背景**：变的是底色透明度，**文字、图标、按钮、边框都不跟着变淡**，提词照样能读。这是它和"把整个窗口设成半透明"的区别。
- **30% 是下限**：再低就透到看不清字了，所以滑块不允许；拉到 100% 即默认观感（深色底 80% 不透明 / 浅色底 93%）。
- **会记住**：设置存在本机，重启后保持。主题（深色 / 浅色）与字号互不影响。
- **不管做题窗口和手机连接小窗**：那两个窗口有自己的外观，这颗滑块只管主窗口。
- ⚠️ 透明度只影响**你这台电脑上看到的画面**。如果对方看的是你的**整个屏幕共享**，共享里同样能看到变透的背景——它不是隐身手段，要防被拍到请用 🕶 隐身（`setContentProtection`：Windows 10 2004 及以后，窗口是**从共享里整个消失**；只有捕获那侧退化成 `WDA_MONITOR` 语义时才会变成黑块）。

## 📸 界面预览

| 浅色 | 深色 |
|---|---|
| ![浅色主界面](docs/main-light.png) | ![深色主界面](docs/main-dark.png) |

> 这两张是 **v1.0.0 的截图**，本版本不再重拍（截图与核心功能无关，占体积）。v1.0.1 在这之上改了
> 转录栏形态（聊天气泡）、历史回答（默认折叠），并新增标题栏 **🎚** 与 **◐**。**界面以应用实际显示为准**——
> 逐颗按钮是什么意思，看上文 **「🧭 界面速查」**那张表。

- 双语实时演示：![demo-bilingual.gif](docs/demo-bilingual.gif)
- 完整演示视频：[MeetingAssistant-demo.mp4](docs/MeetingAssistant-demo.mp4)

## 🔌 支持的 AI 服务（BYOK）

| 能力 | 服务 |
|---|---|
| 流式语音识别（云端） | 阿里云百炼实时识别（推荐）· MiMo（Beta） |
| 分段语音识别 | MiMo · 自定义 OpenAI 兼容服务 |
| 本地语音识别 | FunASR（默认）· MOSS-Transcribe-Diarize（实验）· Whisper（离线兜底） |
| 文本大模型 | DeepSeek（推荐）· 智谱 · Kimi · 硅基流动 · 火山方舟 · Groq · Gemini · Ollama（本地）· 自定义 OpenAI 兼容 |
| 多模态大模型 | DeepSeek flash · Kimi k3 · 火山方舟豆包 Seed（三者可直接复用文本 Key）· Gemini（默认经本地代理）· 自定义视觉模型 |

语音识别与 AI 回答通常各需要一个 Key，同一服务商可复用；
「极简配置」方案只需注册一个平台（MiMo，语音识别与回答共用 1 个 Key）。Key 领取教程见 [API_KEYS.zh-CN.md](docs/user/API_KEYS.zh-CN.md)。

## 🔑 获取并填写 API Key（LLM / 语音识别）

### 先弄清楚要几个 Key

| 你要用的功能 | 需要的 Key | 填在哪里 |
|---|---|---|
| 云端实时转写（推荐） | 阿里云百炼 Key | 向导第 3 步「语音识别」卡片；或 设置 → **语音识别** |
| AI 回答（推荐） | DeepSeek Key | 向导第 3 步「AI 回答」卡片；或 设置 → **模型** |
| 只要一个平台搞定两者 | MiMo Key（Beta） | 向导「极简配置」方案，勾选共用 |
| 截图问答 / 做题读题 | 任一**支持图片**的模型 Key（Gemini / 智谱 / Groq / MiMo / 百炼…） | 设置 → **视觉与搜索**（国内连 Google 需填「视觉代理」，如 `127.0.0.1:7897`） |
| 联网检索兜底（可选） | Tavily / Brave / SerpAPI Key | 设置 → **视觉与搜索** → 网络检索兜底（默认关闭；开了没填 Key 会静默跳过联网） |
| 本地转写（FunASR/MOSS/Whisper）/ 本地回答（Ollama） | 不需要云端 Key | 见下文「本地语音识别」；Ollama 在 设置 → 模型 选本地方案，API Key 留空 |

> 语音识别与 AI 回答是**两个独立的服务商**，通常各需一个 Key；同一服务商（如 MiMo）可以复用同一个。

### 通用填写步骤（每个服务商都一样）

1. 到服务商控制台注册并**实名认证**（国内平台不实名建不了可用的 Key）。
2. 在「API Keys / API-KEY / API 密钥」页面**新建**一个 Key，起个好认的名字（例如 `MeetingAssistant`）。
3. **立刻复制**——绝大多数平台的 Key 只完整显示这一次，关窗后就再也看不到了（丢了就删掉重建，不影响账号）。
4. 回到 MeetingAssistant 粘贴：优先走**首次启动的 5 步配置向导第 3 步**（每张卡片带图文教程和「打开官方密钥页面」按钮）；错过向导则在 **设置** 对应 Tab 的输入框粘贴。也可以点「从剪贴板粘贴」。
5. 点 **「保存并测试连接」**。保存时自动去掉首尾空格、包裹的引号和 `Bearer ` 前缀——多粘了这些也没关系。
6. 测试失败时卡片给出**归一化错误代码**与下一步建议（Key 错 / 余额不足 / 网络不通一眼分清），也可选「暂时保存并稍后重试」。完整代码表见 [TROUBLESHOOTING.zh-CN.md](docs/user/TROUBLESHOOTING.zh-CN.md)。

### 各服务商要点

**DeepSeek（推荐用于 AI 回答）** — [platform.deepseek.com](https://platform.deepseek.com/)：登录后进左侧「API keys」→「创建 API key」→ 复制。默认模型 `deepseek-flash`（首字最快、能读图），强推理档 `deepseek-v4-pro`（适合复盘不适合抢答）；**只接受这两个模型名**，旧名会报 400（应用会把你存过的旧名自动改成 `deepseek-flash`）。提示 `Insufficient Balance` 说明 Key 有效、只需充值。

**阿里云百炼 · 中国大陆站（推荐用于实时转写）** — [bailian.console.aliyun.com](https://bailian.console.aliyun.com/?tab=model)：注册阿里云账号 → 开通「百炼」→ **实名认证** → 停留在**主账号默认业务空间**（子账号/自建空间可能没有实时语音识别权限）→ 右上角头像菜单「API-KEY」→「创建我的 API-KEY」→ 复制。默认模型 `fun-asr-realtime`。报 `Access denied` 多为未开通/未实名；报 `Model not found` 多半是账号属于国际站（国际站接入地址不同，本版本未提供预设，求稳定实时字幕请用大陆站账号）。

**MiMo · 小米（一个 Key 兼顾转写与回答，Beta）** — [platform.xiaomimimo.com](https://platform.xiaomimimo.com/)：小米账号登录 → 控制台「API Keys」→ 新建 → 复制以 `sk-` 开头的 Key。同一 Key 同时填给语音识别与 AI 回答（极简配置方案）。注意它是**分段识别**，按整句返回、字幕跟随性弱于流式方案——这是方案特性，不是故障。

**智谱 GLM（国内直连，有免费档）** — [open.bigmodel.cn](https://open.bigmodel.cn/)：手机号登录（首次需注册+实名）→ 头像菜单「API 密钥」→「新建 API Key」→ 复制。`GLM-4-Flash` 免费额度充足、首字极快，适合低延迟兜底；`GLM-4.6` 是中文质量档，适合行为面与复杂问答；同一账号同一 Key。

**Kimi · 月之暗面（国内直连，k3 可读截图）** — [platform.kimi.com](https://platform.kimi.com/)：手机号验证码登录 → **完成实名认证**（未实名拿不到额度）→ [API Keys 页面](https://platform.moonshot.cn/console/api-keys) →「创建 API Key」→ 立即复制（只显示一次）。默认模型 `kimi-k3`（原生读图，所以「视觉」里可复用同一个 Key）；现场抢答可换 `kimi-k2.7-code-highspeed`（出字更快）。**旧的 `moonshot-v1-*` / `kimi-k2-*` / `kimi-latest` 已全部下线**，填这些名字会被 API 直接拒绝。

**硅基流动 SiliconFlow（聚合站，一个 Key 用多家模型）** — [cloud.siliconflow.cn](https://cloud.siliconflow.cn/)：注册并实名认证 → [账户设置 → API 密钥](https://cloud.siliconflow.cn/account/ak) →「新建 API 密钥」→ 复制 `sk-` 开头的密钥。模型名**必须**是模型广场里的完整 ID（形如 `deepseek-ai/DeepSeek-V3`，带组织前缀、大小写一字不差）；只填 `DeepSeek-V3` 会报模型不存在。Base URL 末尾保留 `/v1`，不要写成 `/v1/`。

**火山方舟 · 豆包（字节跳动）** — [console.volcengine.com/ark](https://console.volcengine.com/ark)：火山引擎账号登录 → 开通方舟并接受模型协议 → [API Key 管理（北京地域）](https://ark.volcengine.com/region:cn-beijing/apikey) → 创建并复制 → 在「模型广场」开通要用的模型并记下 Model Name（形如 `doubao-seed-2-1-pro-260628`，可读图）。方舟的模型名**带日期版本**，版本被替换后旧名字会失效——报模型不存在时回模型广场复制当前的即可；`ep-xxxxx` 那种是你自建推理接入点的 ID，不是模型名。

**Groq（英文编码题极速档）** — [console.groq.com](https://console.groq.com/)：注册登录 →「API Keys」创建并复制（以 `gsk_` 开头）。服务器在海外，中国大陆网络通常需要本机代理。免费档有速率限制。

**Google Gemini（可选，截图问答）** — [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey)：Google 账号登录 →「Create API key」→ 选/建一个 Cloud 项目 → 复制，粘贴到 设置 → 视觉与搜索 的视觉 Key。国内通常无法直连：在「视觉代理」填本机代理地址（如 `127.0.0.1:7897`）。不想折腾代理可改用 MiMo 的 `mimo-v2.5` 做视觉，代理留空。截图问答是可选功能，跳过不影响转写和文字回答。

**Ollama（完全本地，零 Key 零费用）** — 本机安装并启动 [ollama.com](https://ollama.com/) 客户端（默认监听 `127.0.0.1:11434`）→ 命令行 `ollama pull qwen2.5:7b` → 设置里 Base URL 填 `http://127.0.0.1:11434/v1`、模型名与拉取的一致、**API Key 留空**。速度取决于本机硬件，优势是回答完全不经过网络。测试失败先确认 Ollama 在跑（它默认只监听本机回环）。

**自定义 OpenAI 兼容服务** — 准备一个以 `/v1` 结尾的 Base URL、模型名与 Key，填在 **设置 → 模型 → 高级设置**。出于安全考虑，应用只会用系统浏览器打开内置允许列表里的官方页面，自定义服务商的页面请自行访问。

### Key 存在哪里、安全边界

- Key 用**系统凭据服务加密**后写入本机配置：Windows 用 DPAPI，macOS 用钥匙串。系统凭据服务不可用时，应用会在保存**前**弹警告（此时只能弱保护/混淆）。
- 解密后的 Key **只存在于主进程**，界面层永远拿不到，只能看到「已配置」与后 4 位。
- 删除 Key：设置里对应输入框旁「删除 Key」→「确认删除」→「保存」。
- **费用**：BYOK——Key 在服务商处创建、服务商直接向你计费；本应用没有账号、没有服务器、不代收、不分成、不加价。「测试连接」每次只发一个极小真实请求（1 个 token / 约 1.4 秒音频 / 一张 64×64 图），只在你点击时发生。
- Key 泄露 = 别人花你的额度：别贴进聊天记录、截图或公开仓库；泄露了去服务商控制台删掉重建即可，账号不受影响。

## ⚡ 快速开始（普通用户）

全程不需要安装 Node.js / Python，也不需要敲命令（本地转写才需要自备 Python，见下文）。

1. 从 [Releases 页面](https://github.com/lakaka2970/MeetingAssistant-main/releases/latest) 下载
   `MeetingAssistant-<版本>-win-x64.exe`（安装版，当前用户安装、无需管理员）；
   v1.0.4 起不再发布免安装版（portable）；手上还有旧 portable 的人见「版本与更新检查」一节。
   Linux 下是 `...-linux-amd64.deb`（Ubuntu / Debian 首选）或 `...-linux-x86_64.AppImage`；
   建议核对每个产物旁边的 `.sha256` 校验文件。
2. 启动后跟着 **5 步配置向导**走：欢迎 → 选择方案 → 配置服务（粘贴 Key 并「保存并测试连接」）→ 连接测试（检测电脑声音）→ 完成。
3. 播放会议 / 视频，点标题栏 **▶ 开始**，转录导轨开始出字（点导轨展开全部转录）。
4. 在对方那句上点 **⚡答** 生成回答；点亮 **⚡** 让它自动接话；在提词卡导入 **📄简历 / 📋JD** 让回答贴合你的经历。

> 想在真实场景里走一遍，看上文 **「🚀 照这个顺序点：四场典型用法」**——只要字幕 / 面试要 AI 答 /
> 在线测评做题 / 手机当第二屏，每条四到六步。

> Windows SmartScreen 会提示「已保护你的电脑」——安装包**未做代码签名**（不影响功能），确认来源后点「更多信息 → 仍要运行」即可。

详细走查：[QUICK_START.zh-CN.md](docs/user/QUICK_START.zh-CN.md) · 安装说明：[INSTALL_WINDOWS.zh-CN.md](docs/user/INSTALL_WINDOWS.zh-CN.md) · 故障排查：[TROUBLESHOOTING.zh-CN.md](docs/user/TROUBLESHOOTING.zh-CN.md)

macOS 暂无安装包，需从源码运行（系统声音需 BlackHole 虚拟音频设备）：[INSTALL_MACOS.en.md](docs/user/INSTALL_MACOS.en.md)

## ⬆️ 从 v1.0.0 升级：三处默认行为变了

覆盖安装即可，设置与会话数据不会被删除（两者共用 `%APPDATA%\MeetingAssistant\`）。但有三处默认值
和上一版不同，升级后觉得"哪里不对"通常是它们：

1. **回答默认不再请求「思考」**。v1.0.0 把开关留给服务商，于是支持思考模式的模型常常在你没要求时
   开着思考——首字延迟和 token 都在为你看不见的推理付费。现在默认**关闭**，老 `settings.json` 里没这个
   字段，读取时按「关闭」补齐。想要就在 设置 → 模型 → **思考强度** 选 低 / 中 / 高（该下拉框只对支持
   思考模式的模型出现），选「跟随默认」则一个思考参数都不发。
2. **重复导入内容没变的文件会被跳过**（先比 mtime + 大小，再比正文哈希），结果里显示「未变化」，
   不解析、不重新嵌入、不动索引。再点一次「导入文件…」不再是全量重建。
3. **手机远程控制默认开启**。手机上出现 **控制** 栏不是你配出来的——它默认就开着，判断依据是：能连上的
   设备刚被你拿在手里、并输入过那颗只在电脑上显示的 6 位配对码。不想开：设置 → 通用 → 手机显示 →
   取消勾选 **允许手机远程控制**；只想开一部分：下面八个逐项开关。

其余新增（气泡导轨、可折叠历史回答、🎚 回答风格与应答人设、◐ 面板透明度、逐文件导入进度与节摘要、
做题模式）都不改变默认观感。**有一处例外，而且是有意的**：v1.0.4 往稳定前缀里补了口吻与忠实度约束，
篇幅档位也多了一行格式规矩（不写标题表格、不写代码块），所以「什么都不设置时提示词与 v1.0.0 逐字节相同」
这条**不再成立**——升级后服务商侧的前缀缓存会冷一次，之后只要你不改设置就保持稳定（测试钉住的是
"同一版本内字节不变"，不再是"与 v1.0.0 相同"）。这也是这一版回答明显变短、变口语的原因。
完整版本说明：[RELEASE_NOTES_v1.0.4.md](docs/user/RELEASE_NOTES_v1.0.4.md)（v1.0.4：修好被 untagged 发布打断的「检查更新」、新增应用内下载并安装——默认关闭、两次点击、永不自动重启；并重做知识库检索与回答质量——知识库此前从未真正召回）。上一版：[RELEASE_NOTES_v1.0.3.md](docs/user/RELEASE_NOTES_v1.0.3.md)（Linux 原生打包发布、做题模式代码块与答后复核、新增 Kimi / 硅基流动 / 火山方舟）。

## 📱 单屏 / 双屏

标题栏有一个分段控件 **单屏｜双屏**，它决定「答案显示在哪里」：

| | 单屏（原有行为） | 双屏 |
|---|---|---|
| 显示 | 这台电脑的悬浮窗 | 局域网里的手机浏览器 |
| 电脑屏幕 | 看得见窗口 | 主窗自动隐藏、强制隐身，共享/录制里什么都拍不到 |
| 触发 | 点转写气泡上的 ⚡答 | `Ctrl+Shift+S` 整屏截屏答题 · `Ctrl+Alt+A` 答最新一句 · `Ctrl+Alt+S` 框选截屏答题 |
| 持续答 | 自己开 | 进入双屏时自动打开 |

点 **双屏** 会立刻弹出一个**连接窗口**：大二维码、可复制的地址、6 位配对码、已配对设备与在线状态。手机扫码 → 输配对码 → 连上后这个窗口自己收起、主窗随之隐藏。之后要再看二维码，点标题栏的 **双屏**（已在双屏时再点一次就是重新呼出），或 **设置 → 通用 → 手机显示 → 打开连接窗口**。

电脑负责听、查本机题库与资料、调 AI；手机只负责给你看。转写与答案都来自主进程的事件源，**不经过界面窗口**，所以窗口隐藏与否不影响手机收到内容。

连接与配对步骤：

1. 手机与电脑连**同一个 Wi-Fi**（手机别开移动数据兜底，否则它会走别的网段）。
2. 电脑点标题栏 **双屏** —— 连接窗口立刻弹出。
3. 手机相机扫那个**二维码**（手动输地址也行，形如 `https://192.168.10.23:18765/`）。
4. 手机上点「请求配对」后，**回到连接窗口看 6 位配对码**（配对码不会显示在手机上），输进手机即可。
   之后令牌存在手机本地，重开页面直接连。
5. 手机上点一次 **「常亮」**（浏览器要求必须由你点一下才允许保持亮屏）。
6. 电脑上点 **▶ 开始**，转写与答案就会持续推送到手机。
7. 想在**完全不看电脑**的情况下截屏答题：在连接窗口里勾选 **「截屏热键只送手机」**，
   然后按 `Ctrl+Shift+S` 或 `Ctrl+Alt+S`（勾选后两者行为相同：都整屏抓取、答案直送手机，
   电脑这边不弹任何窗口）——拍屏、读题、**先查本机题库**、答案直接出在手机。
   不勾选时 `Ctrl+Alt+S` 恢复常规行为：弹出做题小窗、等你拖框选题目区域。
   读题这一步需要**视觉模型**或本地 OCR：两者都没有时，链路会直接告诉你缺哪一个，
   而不是默默给你一个空答案。用 DeepSeek 的话，视觉模型选 **DeepSeek 视觉·flash**
   即可与文本共用同一个 Key（设置 → 视觉模型）。

**连不上时的排查顺序**：① Windows 第一次监听会弹防火墙提示，必须点「允许」并勾选**专用网络**
（拒绝之后的表现是手机永远连不上、电脑侧毫无异常）；② 确认手机和电脑在同一网段；
③ 连接窗如果显示「未监听」，看它旁边给出的原因（多半是端口被占用）；
④ 手机报证书错误时**分清是哪一种**：`ERR_CERT_AUTHORITY_INVALID` 点「高级 → 继续前往」即可；
若报的是 `ERR_CERT_INVALID`，那是**硬拦、没有任何绕过入口**，直接点连接窗里的 **「改用 HTTP」**；
⑤ 若地址是 `http://` 而手机浏览器仍报 `ERR_PROTOCOL_ERROR`，是浏览器把地址自动升级成了 https——
请完整输入 `http://` 前缀，或关掉浏览器的「始终使用安全连接」。

> 隐私边界：这条链路只在你**主动开启**后才监听端口；数据只在电脑与手机之间直连，不经过任何第三方
> 服务器；关掉开关即停止监听。默认端口 **18765**。

### 在手机上实时改设置（双屏进行中的控制）

连上之后手机页面顶部多出一条 **控制** 栏：折起来是一行状态（转录 / 连续回答 / 内容量·专业度 /
当前会话与已答条数），点开就是控件。会议进行中不用回头碰电脑就能改的东西全在这里：

| 控件 | 对应桌面开关 | 说明 |
|---|---|---|
| 转录 开始 / 停止 | **▶ 开始** | 远程开转录优先走桌面原生采集；走不通时表现为「一直未确认」（见下） |
| 连续回答 开 / 关 | ⚡ 持续答 | 同一个真开关，不是手机侧的本地状态 |
| 内容量 精简 / 标准 / 详尽 | 提词卡「回答风格」 | 下一句回答立即生效，无需重连 |
| 专业度 口语 / 职场 / 技术 | 同上 | 同上 |
| 输入问题 + 发送 | 自由提问 | 手机上**只有文本提问**；回答沿用同一条答案流，出现在手机顶部 |
| 历史回答 | 回答栏历史 | 本次会话的全部已答条目，手机上回看、点一下重新铺满 |

三条使用须知：

- **颜色就是桌面的真实状态**：转录红＝桌面正在转录，连续绿＝连续答已开，蓝＝当前档位。
  关掉的那一项只是中性描边——绿色的「关」按钮是骗人的。
- **点下去不等于生效**：待确认时按钮是黄色描边加省略号，1.5 秒内电脑把新状态推回来才算数，
  否则标成「未确认」并把按钮还给你。**电脑上不会弹任何提示**——远程控制的意义就是不打断你正在共享的屏幕。
- 因此「转录未确认」通常不是坏了：Windows 上浏览器采集需要你**真实点一下页面**才允许录音，
  没有原生产物时也只能走这条路。要稳，还是在电脑上点 **▶ 开始**。

**手机上做不到什么**（这几条是设计边界，不是故障）：

- **改不了 Key、模型、会话，也拿不到你的简历或 JD 文本**——手机能碰的只有上面那六件事。
- **思考强度 / 截屏提问 / 切换会话** 仍只在电脑上：思考强度在 设置 → 模型，整屏截屏要在电脑上按热键
  （可配成「只送手机」），会话切换走托盘「新建会话」。
- **有硬上限**：输入框单条最多 **500 字**，历史一次回看最近 **60 条**，命令最多**每秒 5 条**（连点会提示「操作太快，请稍候」）。
- **授权只在连接那一刻读取一次**：在电脑上取消勾选某项之后，**已经连着**的手机页面仍会显示那个按钮，
  点了会被拒绝并给出文字原因；要立刻让按钮消失，重开一次手机页面（或关掉双屏再开）。

权限在 **设置 → 通用 → 手机显示**：**允许手机远程控制** 是总开关（**默认开启**，因为能让它连上的
设备本来就是你手里那台刚输过 6 位配对码的），关掉后手机上整块控制区直接不出现；下面八个**逐项授权**
可单独收掉某一类，被收掉的项是从手机页面上**移除**而不是变灰。只想给看、不想给改，就把总开关关掉——
推送内容那一栏（转写 / 答案 / 截图）与控制权限是两套独立的开关。

## 💻 本地语音识别（可选，免云端）

应用**自动拉起并回收**本地 sidecar 进程，你只需在设置里选好方案，模型首次运行自动下载。

### FunASR（默认本地方案）

Python 3.10 conda 环境 + `funasr` + `torch`（NVIDIA GPU 推荐）：

```bash
conda create -n funasr python=3.10 -y
conda activate funasr
pip install "torch==2.11.0" --index-url https://download.pytorch.org/whl/cu128   # 按你的 GPU 选择
pip install -r requirements-funasr.txt
```

模型（paraformer ≈880MB / Nano ≈1.7GB）首次运行自动从 ModelScope 下载。解释器查找顺序：
`MC_FUNASR_PYTHON` → 项目 `.venv` → `C:\ProgramData\miniconda3\envs\funasr` → `python`（PATH）。

### MOSS-Transcribe-Diarize 0.9B（实验）

隔离的 Python 3.12 环境，避免 Transformers 5.x 干扰 FunASR：

```powershell
conda create -n moss-asr python=3.12 -y
conda run -n moss-asr python -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cu128
conda run -n moss-asr python -m pip install -r requirements-moss.txt
```

首次运行从 Hugging Face 下载约 1.7GB BF16 权重，设备顺序 CUDA BF16 → CPU。可用 `MC_MOSS_PYTHON` / `MC_MOSS_DEVICE` 覆盖解释器与设备。注意 MOSS 非流式模型，按约 700ms 静音分段整句返回。

### Whisper turbo（离线兜底）

把 [`onnx-community/whisper-large-v3-turbo-ONNX`](https://huggingface.co/onnx-community/whisper-large-v3-turbo-ONNX)
放入 `%APPDATA%/MeetingAssistant/models/onnx-community/whisper-large-v3-turbo-ONNX/`，编码器走 DirectML GPU。

完整平台配置见 [docs/windows/SETUP.zh-CN.md](docs/windows/SETUP.zh-CN.md)（Windows）、[docs/macos/SETUP.md](docs/macos/SETUP.md)（macOS）与 [docs/linux/SETUP.zh-CN.md](docs/linux/SETUP.zh-CN.md)（Linux：PipeWire 系统声音环回、X11 后端与快捷键、开机自启）。

## 🛠 从源码开发

### 环境要求

| 组件 | 要求 |
|---|---|
| 系统 | Windows 10 / 11（64 位）；macOS 14+（Apple silicon） |
| 运行时 | Node.js ≥ 20 与 npm |
| LLM Key | 任意 OpenAI 兼容 API Key（推荐 DeepSeek） |

### 安装与运行

```bash
git clone https://github.com/lakaka2970/MeetingAssistant-main.git
cd MeetingAssistant-main
start.bat          # Windows 一键启动：首次运行自动自检并装配环境，或手动 npm install && npm start
```

> Windows 下双击 `start.bat` 即可，不必先手动执行安装与构建：它会依次自检 Node.js ≥ 20（缺失时给出安装指引）、安装 npm 依赖（默认源失败时自动写入 `.npmrc` 国内镜像并重试一次）、校验 transformers.js 补丁、补下载 Electron 二进制（失败自动改用镜像）、构建，最后启动应用；本地 ASR / OCR / 原生音频等可选能力只做提示，不阻塞启动。逻辑在 `tools/start-check.ps1`（`start.bat` 只是纯 ASCII 壳，cmd 对 UTF-8 批处理会截行）。

> 🇨🇳 npm / Electron 下载慢时，在项目根目录建 `.npmrc`：
> `registry=https://registry.npmmirror.com` 与 `electron_mirror=https://npmmirror.com/mirrors/electron/`

### 常用脚本

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发模式（electron-vite dev，热更新） |
| `npm run build` / `npm start` | 构建 / 预览构建产物 |
| `npm run typecheck` | TypeScript 全量类型检查 |
| `npm test` / `npm run test:python` | 单元测试 / Python sidecar 测试 |
| `npm run verify` | 类型检查 + 测试 + 构建（提交前推荐） |
| `npm run dist:win` | 打包 Windows 安装包（仅 NSIS；portable 自 v1.0.4 起不再发布） |
| `npm run smoke:*` | 各能力冒烟测试（ASR / LLM / RAG / E2E） |
| `npm run smoke:companion` | 手机显示冒烟：真启动主进程，验证端口监听与页面/脚本/证书/KaTeX 均可取 |
| `npm run qa:inventory -- <目录>` | 干跑面试知识库：看某目录能被识别出多少条「准备的答案」 |
| `npm run exam:selftest -- <题库目录> [题目…]` | 干跑做题题库：绑定→配对→检索→给出答案与耗时（不调模型） |

### 可选：原生音频后端（Rust）

默认 `audio.captureBackend = webaudio`，开箱即用。想要 Windows WASAPI 回环直采（无需虚拟声卡）
可构建 `rust/` 下的 napi-rs 模块（`cd rust && npm install && npm run build:release`），产物
`resources/native/meeting-assistant-audio.node` 缺失时自动回退 Web Audio 路径。详见 [rust/README.md](rust/README.md)。

## 📁 项目结构

```
electron/     # 主进程：悬浮窗、隐身、快捷键、设置、IPC、ASR/LLM/RAG 宿主、托盘、做题小窗与题库（electron/exam/）、局域网手机显示（electron/companion/）
src/          # 渲染进程（React）：转录面板、回答会话、知识库、设置、配置向导、做题小窗（src/exam/）
shared/       # 纯数据模块（渲染/主进程共用）：服务商目录、协议、平台、题库解析与检索、人设引擎、判题门控
resources/    # 随包发布的只读载荷：Python sidecar 脚本、托盘图标、内置技能、手机显示页（resources/companion/）
electron/asr/ # 语音识别后端路由（FunASR sidecar / MOSS / 云端 / Whisper）
electron/llm/ # LLM 适配与路由（流式、多模态、失败回退）
electron/rag/ # 简历/JD 索引与检索（本地解析，提问时注入上下文）
tools/        # Python sidecar 服务器与冒烟脚本（funasr_stream_server.py 等）
rust/         # 可选原生音频采集（napi-rs + WASAPI/cpal）
docs/         # 用户文档（快速开始 / API Key / 故障排查 / 平台配置）与截图素材
```

## ✅ 测试与质量

CI（`.github/workflows/ci.yml`）在 Windows 上自动执行：`typecheck` → `npm test` → `test:python`
→ `build` → `verify:patched`（确认 transformers.js 补丁未被依赖安装覆盖）。
本地提交前可跑 `npm run verify`。诊断问题：应用内 **设置 → 通用 → 诊断信息**（或标题栏 `⋯` 菜单）
生成不含敏感内容的诊断报告（仅复制到剪贴板，不落盘），可随 issue 提交。

## 📚 文档索引

| 文档 | 说明 |
|---|---|
| [QUICK_START.zh-CN.md](docs/user/QUICK_START.zh-CN.md) / [EN](docs/user/QUICK_START.en.md) | 面向普通用户的五步快速开始 |
| [API_KEYS.zh-CN.md](docs/user/API_KEYS.zh-CN.md) / [EN](docs/user/API_KEYS.en.md) | 各服务商 Key 领取教程 |
| [README.pdf](README.pdf) | 本文档的 PDF 版（离线分发 / 打印） |
| [TROUBLESHOOTING.zh-CN.md](docs/user/TROUBLESHOOTING.zh-CN.md) / [EN](docs/user/TROUBLESHOOTING.en.md) | 错误代码表与排查指南 |
| [INSTALL_WINDOWS.zh-CN.md](docs/user/INSTALL_WINDOWS.zh-CN.md) / [EN](docs/user/INSTALL_WINDOWS.en.md) | Windows 安装说明（含 SHA256 校验） |
| [INSTALL_MACOS.en.md](docs/user/INSTALL_MACOS.en.md) | macOS 从源码安装与 BlackHole 音频路由 |
| [docs/windows/SETUP.md](docs/windows/SETUP.md) / [zh-CN](docs/windows/SETUP.zh-CN.md) | Windows 平台完整配置（Python / 本地 ASR） |
| [docs/macos/SETUP.md](docs/macos/SETUP.md) | macOS 平台完整配置 |
| [docs/linux/SETUP.md](docs/linux/SETUP.md) / [zh-CN](docs/linux/SETUP.zh-CN.md) | Linux 平台完整配置（PipeWire 环回采集、X11 后端与快捷键、XDG 开机自启） |
| [RELEASE_NOTES_v1.0.4.md](docs/user/RELEASE_NOTES_v1.0.4.md) | **当前版本**说明：「检查更新」修复 + 应用内下载并安装（默认关、两次点击、只装 Windows 安装版）；知识库检索与回答质量重做（此前知识库从未真正召回）；含隐身黑块的实测边界 |
| [RELEASE_NOTES_v1.0.3.md](docs/user/RELEASE_NOTES_v1.0.3.md) | 上一版说明：Linux 原生打包、做题模式代码块与答后复核、三家国内平台、包体与延迟实测 |
| [RELEASE_NOTES_v1.0.2.md](docs/user/RELEASE_NOTES_v1.0.2.md) | 上一版说明：换台机器就连不上的四类修复（虚拟网卡配对地址、证书重签、系统保留端口、出站请求挂起） |
| [RELEASE_NOTES_v1.0.1.md](docs/user/RELEASE_NOTES_v1.0.1.md) | 上一版说明：升级必读的三个默认行为变更、新增内容、已知问题 |
| [RELEASE_NOTES_v1.0.0.md](docs/user/RELEASE_NOTES_v1.0.0.md) | 首个正式版说明与已知问题 |

## ⚠️ 免责声明

1. **试验性质** — 本仓库是个人技术实验与开源研究产物，不是商业产品：没有服务等级承诺，没有合规审计，也不面向任何受监管场景。
2. **不通过本工具获取利益** — 软件本身免费、开源、不含内购或分成；调用大模型与语音识别产生的接口费用由你自己的 API Key 结算，与本仓库及其作者无关。
3. **使用后果由使用者承担** — 转录与回答均由 AI 生成，可能不准确、不完整甚至完全错误。任何因使用本工具导致的后果——面试 / 会议中的判断失误、纪律或法律风险、数据外泄、账号与费用损失——由使用者本人承担，作者不承担责任。
4. **自行确认合规** — 请在对方知情同意、且遵守所在机构规定的前提下使用；学校、公司或考试主办方明令禁止辅助工具的场景不要使用。

应用内同样有这段文字：主界面「帮助与教程 → 13. 免责声明」，首次运行的配置向导在「完成」页也会显示一行短版。以上四点的法律基础是 [Apache License 2.0](LICENSE) 第 15、16 条（按现状提供、不提供担保、不赔偿损害）。

## 🙏 参考项目与致谢

本工具是参考 [JWM0203/MeetingCopilot](https://github.com/JWM0203/MeetingCopilot)（"Real-time meeting & interview copilot for Windows and macOS"，TypeScript，Apache License 2.0）**改进和开发**出来的：会议 / 面试副驾的整体形态与思路来自该项目，本仓库在其基础上继续开发。v1.0.1 里的转录泡泡框与悬停作答、知识库主流格式导入与本地节摘要、简历 / JD 人设与提示词编辑、手机侧远程控制、面板透明度等，都是本仓库自己的实现与改动。感谢上游项目。

## 🔄 版本与更新检查

托盘菜单里的 **检查更新** 会向 GitHub 查一次最新版本，结果**直接写在那一行菜单上**：`检查更新 · 已是最新` / `检查更新 · 发现新版本 v1.0.4`（此时下面多一行 **打开下载页面**）。

**默认它只告诉你，不动你的机器。** 想让它自己装，要你在 设置 → 通用 → 更新检查 里显式打开 **发现新版本时提示我下载并安装**（v1.0.4 起，**默认关闭**）。打开后的每一步仍然都要你点：

| 步骤 | 谁触发 | 会发生什么 |
|---|---|---|
| 检查 | 你点托盘「检查更新」，或开了「启动后自动检查一次」 | 向 GitHub 查询；开了安装开关时会多问一次安装清单 `latest.yml`（同样只暴露 IP 与版本号） |
| 下载 | **你点「下载并安装 v1.0.4」** | 才开始下载约 118 MiB；浮层显示真实百分比，中途可取消 |
| 安装 | **你在浮层里再确认一次** | 应用退出 → 静默覆盖安装 → 自动重新打开；设置、会话、题库都不丢 |

它**不会**自己下载、不会自己安装、更不会自己重启——这三条不是口头承诺，是被测试钉住的（electron-updater 的 `autoDownload`、`autoInstallOnAppQuit` 默认都是"会"，本版显式关掉并有对照测试）。**只有 Windows 安装版（NSIS）能这样更新**：Linux 包不行；v1.0.4 起也不再发布免安装版（portable），手上还有旧 portable 的人升级请直接用安装版覆盖，设置里会说明为什么那个开关在这台机器上不生效，而不是给你一个点不动的按钮。

- ⚠️ **安装包未做代码签名**，所以这条链路的完整性来自 `latest.yml` 里的 SHA-512、来源真实性只剩"到 github.com 的 https 没被中间人换包"。这也是本版**没有**开放"更新源镜像"的原因：清单和安装包同源分发时，哈希不构成第二道防线。连不上 GitHub 请继续用 **打开下载页面** 自己下。

- **默认不联网检查**。可选的「启动后自动检查一次」在 设置 → 通用 → 更新检查，**默认关闭**，打开后也是每天最多一次。这个请求会暴露给 GitHub 的信息只有：你这台机器的 IP、当前版本号、以及一个标识本应用的 User-Agent；不发送任何文件、路径或会话内容。
- 连不上 `api.github.com` 时，同一个设置页可以填一个 **https** 开头的镜像基址；检查失败会在托盘上显示 `检查更新 · 检查失败`，日志里是 `[update] 检查失败：<原因>`。**镜像只覆盖"检查"这一步**：安装清单 `latest.yml` 与安装包本身永远从 GitHub 直接取。
- 未发布的 **draft** release 查不到，只有你 Publish 之后才会出现在结果里。
- **从 v1.0.1 升上来的人**：更新检查这个功能本身要随新版本发出去才生效，所以 v1.0.1 用户第一次仍需**手动**下载覆盖安装（设置与会话都在 `%APPDATA%\MeetingAssistant\`，不会被清掉）。

## 📄 开源许可

[Apache License 2.0](LICENSE)

---

## English

**MeetingAssistant** is a real-time meeting / interview assistant for Windows, macOS and Linux. It captures
the other party through **system loopback audio** (no bot, no integration—works with any meeting app),
transcribes it with streaming ASR, and generates **first-person answers you can read aloud**, powered
by your own BYOK (bring-your-own-key) LLM provider. It is local-first: the default ASR backend
(FunASR) runs on your machine and audio never leaves it unless you configure a cloud provider.
A printable/offline copy of this document is available as [README.pdf](README.pdf).

**Highlights**

- Streaming ASR: local FunASR (default), Alibaba Cloud Bailian realtime (recommended cloud), MiMo, experimental MOSS-Transcribe-Diarize, offline Whisper fallback
- Per-line ⚡Ans answers + 🎤 optional mic channel; text (`纯文本`) or multimodal/vision mode with screenshot Q&A
- Transcript as chat bubbles: one bubble per sentence, coloured by speaker, wrapping inside the bubble; **copy / translate / ⚡Ans** appear on hover or keyboard focus instead of sitting there permanently. **⤢** opens the full-transcript panel (clicking a bubble no longer does), the rail's edge drags to resize, and the answer history above the prompt card collapses to a single "Answer history · N" row.
- 🎚 **Answer style, switchable mid-meeting**: length (brief / standard / detailed) × register (plain / work / tech) × persona, all from the title bar, applied to the next answer with no restart. Up to 12 saved personas (Settings → General → Advanced → Persona library, one tap drafts a persona from your resume/JD), and an **advanced prompt editor** for the three prompt layers (base persona / style directives / custom appended instructions) with a live assembled-prefix preview. Leaving a layer empty uses the built-in wording, and an untouched install sends **the same bytes** to the model it sent before the upgrade.
- Thinking is off by default: reasoning-capable models no longer bill you in first-token latency and tokens for reasoning you never asked for; pick low/medium/high per preset in Settings → Model if you want it.
- Knowledge panel: import your resume/JD (`.md/.txt/.docx/.pdf/.pptx`), parsed and indexed locally, only sent to your LLM as context when asking; each session is one interview with its own material
- Batch document import reports itself: Settings → Knowledge takes single files (multi-select) or a whole folder, shows `Importing 12/37…` while it runs and one row per file — imported / unchanged / skipped / failed — with the reason (unsupported format, no extractable text, parse failed, index not ready). Re-importing an unchanged file is skipped by content hash instead of rebuilding the index, and each imported document is cut into sections whose extractive summaries go into the index for document-level questions — locally, with no model call and no cost.
- Prepared answers surface first: `问：… 答：…` / `Q: … A: …` / `【问题】…【回答】…` blocks in your documents or notes are auto-detected and indexed by question; on a hit the prompt card shows your prepared answer verbatim (local, tens of ms) and the AI only enriches it — no network on that path
- Exam mode (做题模式): a separate small floating window, forcibly invisible to screen capture, for online assessments. Drag over the question on screen → it is read (local OCR first, vision model otherwise) → **your local question bank answers it in ~1 ms, offline**; the LLM only covers what the bank lacks, and the web only on an explicit opt-in. Four sub-modes, each bound to its own folder: aptitude/essay, coding/technical, personality, other. Paired real-exam PDFs (`…-学生版.pdf` + `…-答案版.pdf`, keys like `N.【答案】D。解析：…` or `1~5 BACDB`) are joined by (section, number) and **refuse to pair when the two papers' sections disagree** — a wrong answer with confidence is the one outcome this must never produce; when the OA page shuffles the options, the answer is re-anchored onto the option text and the on-screen letter. Reading the screen needs either `npm i tesseract.js` (offline, tried first) or a vision-capable key; with neither, paste the stem into the bank field and use **Answer this** for the same bank → AI → web chain. Binding one shared parent folder to all four sub-modes is fine — the index is literal, so extra material can only ever surface as a "similar question" to confirm, never as a direct answer.
- ◐ **Panel transparency, dragged mid-meeting**: this overlay's only opaque layer is its backdrop, so a slider (30–100%) lets the screen behind show through — from the title bar's **◐** (applies as you drag, remembered when you release) or Settings → General. Only the backdrop fades; text, icons and buttons stay full strength. Default 100% looks exactly like the previous version. Note this changes the composited image, so a viewer of your full-screen share sees the fade too — it is not a stealth tool; use 🕶 stealth for that.
- Phone display over the LAN (设置 → 手机显示): the machine becomes a local-only web service and a phone browser shows the live transcript plus the current answer in large type — streamed token by token, maths typeset with KaTeX. The bridge taps the ASR/LLM/exam event sources **inside the main process**, not the UI, so the PC side can stay hidden or never open a window at all: nothing on this screen is in a shared capture. It also carries the headless screen-answer path — with 「截屏热键只出答案到手机」 on, one press of the screenshot hotkey captures the screen, reads it, **checks your local question bank first** and puts the answer on the phone without raising a window. Latency is an explicit quantity here, not a vibe: the phone calibrates the two clocks with ping/pong so the milliseconds it prints are real end-to-end cost, and the settings row shows wire latency plus how many frames were dropped because a phone could not keep up. Pairing is a 6-digit code → long-lived token, where **the code is only ever displayed on this machine** and never sent back to the device that asked, so nothing else on the LAN can pair itself. HTTPS with a self-signed cert is the default — it encrypts the LAN hop *and* is the only context where the browser's screen Wake Lock exists, so the phone does not dim mid-meeting. Self-signed stops passive sniffing, not an active man-in-the-middle: trusted networks only. Off unless you enable it; default port 18765.
- Two modes stay apart by construction: exam banks and the personality persona live in their own store and never enter the interview RAG index, so civil-service arithmetic cannot start answering interview questions, or the other way round.
- Continuous answering is now gated: greetings and logistics never cost a model call, only a genuinely ambiguous line gets one tiny classifier request, and any timeout or failure falls back to answering.
- Web search is the fallback, not the default: only a question the knowledge base cannot answer at all reaches your own search key (Tavily / Brave / SerpAPI, off by default), under a hard 2.5 s deadline, and the answer cites what came back
- Journal maths render properly: `$…$`, `$$…$$`, `\(…\)`, `\[…\]` are typeset with KaTeX (space-padded `$ … $` included), and `**bold**`, `*italic*`, `` `code` `` and `### headings` are rendered instead of shown raw
- Sessions are deletable: 🗑 drops the conversation, its transcript and everything its resume/JD contributed to the index, after a confirmation
- BYOK: keys encrypted on-device; no account system, no servers, no reseller fees
- Stealth mode hides the window from screen share/screenshots (effective on Windows); global hotkey `Ctrl+B` + system tray to bring it back
- 5-step first-run wizard, real connection tests (14 normalized error codes), status chips, local diagnostics, in-app help — bilingual UI (中文 / English)

**The title bar, left to right** — what each glyph actually is, so the first launch is not a scavenger
hunt. Left group controls capture, middle group controls the answers, right group is entry points:

**▶ Start / ● Stop** system audio · input-device dropdown (macOS or input capture) picks where the other
party comes in · **Single | Dual·N** where answers show (N = phones online now) · **⚡** auto-answer ·
**👁** plain-text ⇄ vision model (screenshot Q&A) · **中 / EN** answer language · **🎤** transcribe your own
voice on a second channel · **🕶** stealth from capture · **🎚** length × register × persona ·
**◐** panel transparency · **📚** knowledge panel · **⚙** settings · **⋯** overflow menu (latency HUD,
**Exam**, diagnostics, help & guides, re-run the wizard) · **—** hide (`Ctrl+B` or the tray brings it back) ·
**✕** quit. Outside the bar there are only two surfaces: the transcript rail (hover or Tab a bubble for
**copy / translate / ⚡Ans**; **⤢** opens the full panel; drag the right edge to resize) and the prompt card
(**📄Resume / 📋JD / 🗑** plus the collapsible **Answer history · N** row).

**Four typical sessions, in order** — *captions only*: play anything → **▶ Start** → **● Stop** when done.
*Interview*: import **📄Resume / 📋JD** (or **📚** for a folder) → optionally pick length and persona in
**🎚** → **▶ Start** → **⚡Ans** on their line, or light up **⚡** and let it answer; **🕶** keeps it out of
the recording. *Online assessment*: **⋯ → Exam** → choose the sub-mode and its bank folder → drag-select
the question (bank first, ~1 ms, offline) → LLM only if the bank misses. *Phone as a second screen*:
same Wi-Fi → **Dual** → scan the QR, type the 6-digit code that **only shows on this PC** → tap **Keep
awake** → **▶ Start**; the phone's **控制** bar then drives transcript, auto-answer, length and register.

**Operating guide (short version)** — the full click-level walkthrough is in the Chinese sections
「界面与操作详解」/「单屏 / 双屏」above; the same docs exist in English under `docs/user/`:

- **Transcribe**: play any audio on the PC → title bar **▶ Start**; the rail shows one chat bubble
  per sentence. Hover (or Tab to) a bubble for **⧉ copy / translate / ⚡Ans**; **⤢** in the rail header
  opens the full-transcript panel — clicking a bubble no longer expands it. Drag the thin strip on
  the rail's right edge to resize (10–50%). Optional **🎤 Mic** transcribes your own speech on a separate channel.
- **Answer**: click **⚡Ans** on any line; toggle **Auto-answer** for continuous mode (gated),
  **答:中/答:EN** for answer language, **plain-text/multimodal** to switch to the vision model
  (screenshot Q&A). **🎚** switches answer length, register and persona for the next answer; the
  **Answer history · N** row above the prompt card expands and collapses (collapsed by default, and
  remembered). **🗑** deletes the whole session (transcript, indexed resume/JD, prepared answers).
- **Resume/JD**: **📄Resume / 📋JD** on the prompt card import `.md/.txt/.docx/.pdf/.pptx`, parsed and
  indexed locally. `Q:/A:` blocks surface your prepared answer verbatim before the AI enriches it;
  web search (Tavily/Brave/SerpAPI, off by default, 2.5 s cap) only fires when the local KB misses.
- **Knowledge documents**: Settings → Knowledge → **Import files…** (multi-select) or **Import folder…**
  — per-file progress and a per-file verdict with the reason when something did not go in; unchanged
  files are skipped by content hash, and each document's section summaries are produced locally.
- **Prompts**: Settings → General → Advanced → **Persona library** (up to 12, or draft one from your
  resume/JD) and **Advanced prompt editor** (the three layers, grey placeholder = built-in wording,
  empty box = use it, plus the assembled-prefix preview). Thinking effort lives in Settings → Model
  and defaults to **off**.
- **Panel transparency**: title bar **◐** (or Settings → General) drags the backdrop between 30% and
  100%, so the overlay stops hiding whatever is behind it. Only the backdrop fades — text, icons and
  buttons keep full strength — and 100% is exactly the default look. ◐ applies while you drag and is
  remembered when you let go; the Settings row applies on Save. This changes what *you* see: to hide
  the window from a recorder or a share, use **🕶 stealth**.
- **Exam mode**: title bar **做题** opens a capture-invisible panel bound to per-mode bank folders;
  drag-select a question (or `Ctrl+Shift+S` full-screen / `Ctrl+Alt+A` last line / `Ctrl+Alt+S`
  region) → local bank first (~1 ms, offline) → LLM → optional web. See the Chinese section for the
  four sub-modes and the accuracy rules.
- **Phone display**: title bar **dual-screen** (or Settings → General → Phone display) opens the
  pairing window — scan the QR, enter the 6-digit code **shown only on the PC**, tap **Keep awake**
  on the phone. Hotkeys can be set to deliver answers phone-only without raising any window.
- **Remote control from the phone**: once paired, the phone page grows a **控制** bar whose expanded
  half holds exactly six things — transcript start/stop, continuous answering, answer length and
  expertise, a text-only question box, and this meeting's answer history. Colours are the desktop's
  real state (red = capturing, green = continuous); a tap shows a pending outline for 1.5 s and turns
  into 未确认 if the desktop never reports the value, and **nothing pops up on the desktop** — that is
  the point. Permissions: **Settings → General → Phone display → Allow remote control** defaults to
  **on** (a device that got this far was just held in your hand and typed the 6-digit code shown only
  here), with eight per-item grants underneath; a revoked item disappears from the phone page rather
  than greying out. Want a screen with no controls at all? Turn the master switch off.
- **Hidden window**: default summon hotkey `Ctrl+B`, or the tray menu (start/stop, new session,
  settings, service status, help, update check, quit).
- **Latency HUD** (bottom-right): end-to-end speech→caption (last / p50 / p95), first-token and
  reasoning time — each entry has a hover explanation.

**Getting and filling API keys** — a key is a credential you create in a provider's console; it is
not your password, it spends your money, and it can be revoked any time. You normally need two:
one for speech recognition (Alibaba Cloud Bailian, mainland account) and one for AI answers
(DeepSeek recommended); MiMo covers both with a single key (Beta); Zhipu GLM-4-Flash offers a
generous free tier; Groq is a fast overseas lane; Ollama needs no key at all (local, leave the key
field empty, base URL `http://127.0.0.1:11434/v1`). Fill them in **step 3 of the first-run wizard**
(each card has a tutorial and an "open key page" button) or under the matching Settings tab
(**Speech recognition / Model / Vision & search** — the latter also holds the optional vision-model
key, its proxy field, and the web-search fallback keys). Always press **"Save and test
connection"**: it strips stray quotes/`Bearer ` prefixes, then sends one tiny real request and
reports a normalized error code on failure. Keys are encrypted via DPAPI (Windows) / Keychain
(macOS), live only in the main process, and the UI only ever shows the last 4 characters. Step-by-step
per-provider instructions: [API_KEYS.en.md](docs/user/API_KEYS.en.md).

**Install**: Windows — the NSIS installer (portable exes are no longer published as of v1.0.4); Linux — the `.deb` (preferred: it
configures Chromium's sandbox for you) or the `.AppImage`. Verify the `.sha256` sidecar file each
artifact ships with. macOS: run from source (needs a virtual audio device such as BlackHole) — see
[INSTALL_MACOS.en.md](docs/user/INSTALL_MACOS.en.md).

**Upgrading from v1.0.0**: install over the top — settings and sessions are kept (both live in
`%APPDATA%\MeetingAssistant\`). Three defaults differ from the previous version, and "something feels
off" after an upgrade is usually one of them: **thinking is off by default** (a reasoning-capable model
no longer bills you in first-token latency and tokens for reasoning you never asked for — re-enable it
per preset in Settings → Model → **Thinking effort**); **re-importing an unchanged file is skipped** by
mtime + content hash instead of rebuilding the index, shown as *unchanged*; and **remote control from
the phone ships enabled** — a device that got this far was in your hand and typed the 6-digit code that
only ever displays here (Settings → General → Phone display → *Allow remote control* to switch the whole
bar off, or use the eight per-item grants). Everything else v1.0.1 adds changes nothing unless you touch
it: an untouched install sends **the same prompt bytes** to the model that v1.0.0 sent. Full notes:
[RELEASE_NOTES_v1.0.1.md](docs/user/RELEASE_NOTES_v1.0.1.md).

**Run from source**: `git clone … && npm install && npm run build && npm start` (Node ≥ 20). Full
walkthrough: [QUICK_START.en.md](docs/user/QUICK_START.en.md). Key guides:
[API_KEYS.en.md](docs/user/API_KEYS.en.md). Troubleshooting:
[TROUBLESHOOTING.en.md](docs/user/TROUBLESHOOTING.en.md).

**Supported providers**: DeepSeek, Alibaba Cloud DashScope (CN/INTL), MiMo, Zhipu, Kimi, SiliconFlow,
Volcano Ark, Groq, Gemini,
Ollama, plus any OpenAI-compatible endpoint — see `shared/providerCatalog.ts` (single source of truth).

**Disclaimer**: (1) *experimental by nature* — this repository is a personal technical experiment and
open-source research build, not a commercial product: no service-level commitment, no compliance audit,
and it is not meant for regulated settings. (2) *no profit is taken from this tool* — the software is
free and open source with nothing to buy and nothing to share, and LLM / speech-recognition API costs are
billed to your own key, unrelated to this repository or its author. (3) *consequences belong to the user*
— transcripts and answers are AI-generated and may be inaccurate, incomplete or simply wrong, so any
result of using this tool (a misjudgement in an interview or meeting, disciplinary or legal risk, leaked
data, account or billing loss) is borne by the person using it; the author accepts no liability.
(4) *check your own compliance* — use it where the other party is aware and your organisation allows it,
and not where a school, employer or exam board bans assistive tools. Sections 15 and 16 of the Apache
License 2.0 (provided "as is", no warranty, no damages) are the legal basis for all four points. The same
text ships inside the app: "Help & guides → 13. Disclaimer", plus one short line on the wizard's final
step.

**Acknowledgements**: this tool was **developed and improved with reference to** [JWM0203/MeetingCopilot](https://github.com/JWM0203/MeetingCopilot) — "Real-time meeting & interview copilot for Windows and macOS" (TypeScript, Apache License 2.0), which is where the overall shape of a meeting / interview copilot comes from; this repository continues from there. The v1.0.1 work listed above — the bubble transcript rail with hover-to-answer, mainstream-format knowledge import with local section summaries, resume / JD personas and the prompt editor, phone-side remote control, and panel transparency — is this repository's own implementation. Thanks to the upstream project.

**Updates**: **Check for updates** in the tray menu asks GitHub for the latest release and writes the answer into that same menu line — `Check for updates · up to date` or `… · v1.0.4 available`, which then adds **Open download page**. By default that is all it does: it tells you, it does not touch your machine.

To let it install for you, turn on **Offer to download and install a newer release** in Settings → General → Update checks (v1.0.4+, **off by default**). Even then every step is a click:

| Step | Triggered by | What happens |
|---|---|---|
| Check | you click 检查更新, or the once-a-day launch check | a query to GitHub; with installing enabled, one extra request for the `latest.yml` manifest (same exposure: IP and version only) |
| Download | **you click Download and install v1.0.4** | only then does ~118 MiB start moving; the overlay shows real progress and you can cancel |
| Install | **you confirm once more in the overlay** | the app quits, the installer runs silently, the app reopens; settings, sessions and question banks are kept |

It does not download unasked, does not install unasked and never restarts itself — enforced in code, not in prose: electron-updater ships with `autoDownload` and `autoInstallOnAppQuit` both `true`, and this version turns them off under test. **Only the Windows installer (NSIS) can update this way**; the Linux packages cannot, and as of v1.0.4 the portable exe is no longer published at all — anyone still running one should install the NSIS build over it. Settings names which case you are in instead of showing a dead button.

- ⚠️ **The installers are not code-signed.** Integrity comes from the SHA-512 in `latest.yml`; provenance rests on https to github.com not being swapped. That is also why no "mirror update source" is offered: when the manifest and the payload come from the same host, the checksum is one layer, not two. If GitHub is unreachable, keep using **Open download page**.
- The launch-time check is **off by default** and, once enabled, runs at most once a day; that single request reveals only this machine's IP, the version in use and an app User-Agent — no files, paths or session content. A mirror base URL (https only) can be set where api.github.com is unreachable, and a failed check says so in the menu plus `[update] check failed: …` in the log. The mirror covers the *check* only: the installer's manifest and payload always come from GitHub itself.
- Releases are published as **drafts** and stay invisible to `releases/latest` and to `/releases/download/<tag>/latest.yml` until a human publishes them, so publishing is part of shipping an update, not paperwork after it. Anyone on v1.0.1 must still install the next version by hand once, because the checker only exists from the release that ships it.

**License**: [Apache-2.0](LICENSE). The installers are not code-signed (`v1.0.2`) — download only from
this project's Releases page.