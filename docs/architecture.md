# Radian 架构

本文记录 Radian 当前的架构和已定决策。最低支持 pi 1.0.0（`@earendil-works/pi-coding-agent`），按 1.7.0 的文档编写；协议细节以所装 pi 版本附带的文档为准。

## 定位

Radian 只服务 pi，不做多 agent 客户端。它和 pi TUI 的关系，类似 Codex desktop 和 Codex CLI：背后跑的是 CLI 本体，两边看到的是同一批会话。

## 已定决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 接入协议 | pi 原生 RPC（`pi --mode rpc`） | ACP 是通用协议，会丢掉 pi 的会话树、扩展 UI 和斜杠命令。RPC 能覆盖桌面端需要的全部功能 |
| pi 来源 | 用户自己安装的 pi，不内置 | 和 TUI 的版本、扩展、配置、会话格式天然一致 |
| 为什么不嵌 SDK | 嵌 SDK 会把 pi 版本绑在 Radian 的发布上 | pi 文档建议 Node 宿主优先用 SDK，但 SDK 是打包进应用的，和"用用户的 pi"矛盾 |
| RPC 客户端 | 自己写一层薄客户端，不依赖 pi 的 npm 包 | 用官方 `RpcClient` 会把客户端版本打包死，又和用户的 pi 版本脱节 |
| 会话存储 | 直接读 pi 的 JSONL 会话文件，不自建副本 | 唯一数据源头，和 TUI 自动同步 |
| 外壳 | Electron | pi 是 Node 写的；用 Tauri 也要带 Node sidecar，体积优势就没了 |
| 前端 | React + TypeScript strict + Zustand + Tailwind | 和 sori 一致 |
| 组件库 | shadcn/ui（base-nova 风格，底层 Base UI），图标用 Tabler | 源码在项目内，可以改到底 |
| agent 对话 UI | 自己写，不用 assistant-ui | pi 的会话模型（树、压缩、插话和追加队列、扩展消息）转成它的消息模型会丢语义，难点它也不帮忙；它和 AI Elements 只作交互参考 |

## 进程架构

```
Renderer（React + Zustand）
  会话列表 / 对话流 / 分支树 / 扩展弹窗 / diff 视图
        │  typed window.radian（Preload）
Main
  ├─ PiLocator     找到用户的 pi，检查版本
  ├─ SessionIndex  扫描并监听 ~/.pi/agent/sessions/**.jsonl
  ├─ AgentHost     每个打开的会话一个 pi rpc 子进程
  ├─ RpcClient     LF 分隔的 JSONL 收发，按 id 对应请求和响应
  ├─ EventBridge   RPC 事件 → 合并增量 → 按会话推给 Renderer
  └─ UiBroker      extension_ui_request ↔ Renderer 弹窗 ↔ extension_ui_response
        │  stdin/stdout JSONL
pi --mode rpc（用户安装的 pi）
```

### Main 各模块职责

- **PiLocator**
  - 从 Finder 或 Dock 启动的应用拿不到用户 shell 的 PATH，所以要通过用户的登录 shell 解析出完整 PATH，用成熟的包实现（如 `shell-env`）。
  - 设置里允许手动指定 pi 路径，作为兜底。
  - 每次启动都重新检测，不缓存路径（nvm 用户切换 Node 版本后，旧路径可能失效）。
  - 运行 `pi --version`，低于最低支持版本就提示升级。
  - 找不到 pi 时显示引导页，给出安装命令和文档链接，不替用户安装。
- **SessionIndex**
  - RPC 没有列出会话的命令，由 Radian 自己扫描 pi 的会话目录。默认结构：`~/.pi/agent/sessions/--<cwd>--/<timestamp>_<session-id>.jsonl`，其中 `<cwd>` 去掉开头的分隔符，`/`、`\`、`:` 替换成 `-`。这个目录名是有损的（原路径里的 `-` 无法还原），所以工作目录一律取文件头里的 `cwd`。
  - 会话目录按 pi 自己的优先级确定（pi 1.7.0 的 `docs/sessions.md`、`docs/settings.md`）：环境变量 `PI_CODING_AGENT_SESSION_DIR` → 用户级 `settings.json` 的 `sessionDir` → `<agentDir>/sessions`（agentDir 取 `PI_CODING_AGENT_DIR`，默认 `~/.pi/agent`）。环境变量从登录 shell 读取。
  - 已知限制：项目级 `.pi/settings.json` 也可以设置 `sessionDir`，把某个项目的会话存到别处，全局扫描看不到这些会话。等有需要时，再按"最近用过的项目"补充扫描。
  - 扫描是递归的（最多 3 层），不依赖 `--<cwd>--` 这层目录结构，自定义 `sessionDir` 也能用。子 agent 的会话嵌在更深的 `run-*/` 目录里，因此不会出现在主列表中，这是有意的。
  - 会话目录在启动时解析一次。运行中修改 `sessionDir` 或相关环境变量，要重启 Radian 才生效：每次刷新都重新起登录 shell，代价不值得。
  - 单个文件或子目录读不了（权限问题）就跳过并记日志，不影响整个列表；根目录本身读不了才报错。配置的根目录可以是符号链接，嵌套的符号链接不跟随。
  - 只解析文件头（`{"type":"session","version":3,...}`）和列表需要的摘要：会话名、首条用户消息、修改时间。
  - 用文件监听感知 TUI 新建或更新的会话。
  - 解析要宽容：跳过不认识的 entry 类型；遇到不认识的会话 `version`，就只读打开。
- **AgentHost**（`src/main/agents/host.ts`）
  - 选中会话时才启动子进程：已有会话用 `pi --mode rpc --session <file>`，工作目录取会话头里的 `cwd`；新会话用 `pi --mode rpc`，工作目录由用户在文件夹选择框里选。启动后用 `get_state` + `get_messages` 组成快照交给界面。
  - 只允许打开 SessionIndex 列表里的会话文件，界面不能让主进程打开任意路径。格式版本比 Radian 支持的新的会话不启动 pi，直接报错，避免被写入。
  - 同一个会话文件已有进程就复用；并发打开同一会话共用一次启动。
  - 状态：`agent_start` → running，`agent_settled` → idle，进程退出 → exited。在 `agent_settled`、改名、改思考程度、改模型之后重新 `get_state`，把新的会话文件路径、名称、模型推给界面——新会话第一次发消息后才有文件，就靠这一步。
  - 不在运行、且 10 分钟没有来自界面的命令的进程自动关闭；界面上显示"已关闭"，点"Reopen"重新打开。
  - 传给界面的模型信息只保留 id、名称、provider、是否支持推理、上下文窗口，配置里的其他字段（可能含 provider 请求头）不出主进程。
  - 正常关闭：关掉 stdin，5 秒后 SIGTERM，再 3 秒 SIGKILL。退出应用时等所有进程关闭，最多 10 秒。
  - 待做：检测到 pi 版本变化后重启空闲进程。
- **RpcClient**
  - 只按 LF 切分记录，并去掉可能多出来的 CR。不能用 Node 的 readline。
  - 要持续读取 stdout，否则 pi 会卡住。
  - 发送 `prompt` 之前先订阅事件。
  - 收到"未知命令"的错误时，相应功能降级为不可用，而不是报错。
- **事件批量推送**（目前在 AgentHost 里）
  - `message_update` 推送很频繁，每个会话的事件在主进程里最多缓冲 16ms 再合并成一批发给 Renderer，保持顺序。
- **UiBroker**
  - 需要回复的对话框：`select`、`confirm`、`input`、`editor`。主进程记下待回答的对话框（放进快照，界面重开也能恢复），界面在输入框上方显示最早的一个，用户的回答用 `extension_ui_response` 发回，`id` 对应。
  - **pi 不会告诉客户端对话框已经不等了**（超时、被中止信号解决时都没有事件），所以 Radian 自己判断：
    - 请求带 `timeout`（大于 0）时，主进程按到期时间自己关掉；`0` 或没有表示 pi 一直等。
    - 用户在 Radian 里按停止时，对所有待回答的对话框回复 `cancelled`，一起关掉。pi 对已经解决的 id 会忽略回复，多发不出错。停止请求还没完成时新弹出的对话框（比如 `agent_end` 钩子里问的）也直接取消，不显示。
    - **不能**在一轮 `agent_settled` 时关闭：运行中也能执行扩展命令（比如弹编辑器的命令），它的对话框可以活过这一轮。
    - 代价：被扩展自己的中止信号解决、又没有超时的对话框，会一直显示到用户手动关闭。所以对话框卡片不锁住输入框。
  - 有待回答的对话框时，不做空闲回收，外部写入触发的重新加载也推迟到对话框关闭之后。pi 正在等用户，这时重启会让扩展拿到错误的结果。
  - 运行扩展命令的 `prompt`（比如 `/some-command`），pi 要等命令执行完才回复，其中包括等用户回答对话框，所以这个请求不能有超时。发送等待期间输入框显示停止按钮，命令卡住时用户可以中止。
  - 不需要回复的通知：`notify` 显示在对话流里；`setStatus` 显示在输入框下方；`setWidget`（只支持若干行文字）按位置显示在输入框上方或下方；`set_editor_text` 替换输入框草稿；`setTitle` 忽略。
  - RPC 模式下，TUI 专用的扩展能力（`custom()`、终端输入、主题、页眉页脚）都不可用，GUI 本来也渲染不了这些。
  - RPC 模式启动时 pi 不会弹"是否信任项目"：没有保存过信任决定、`defaultProjectTrust` 又是默认的 `ask` 时，按不信任处理，这个项目的 `.pi/extensions` 不会加载。用户在 TUI 里信任过的项目不受影响。

## 关键运行规则

1. **一轮工作的结束以 `agent_settled` 为准**，不是 `agent_end`。
2. **命令返回成功只代表 pi 收下了。** 模型调用失败和中止都从事件流里看，不会有第二个响应。
3. **运行中发消息**要用 `steer`、`follow_up`，或者 `prompt` 带上 `streamingBehavior`，否则会报错。
   - Radian 每次 `prompt` 都带上 `streamingBehavior`（默认 steer，⌥↵ 为 followUp，和 TUI 一致）。pi 空闲时会忽略它，这样刚发出一条、界面还没收到"开始运行"时再发，也不会被拒。
   - **停止前先清空队列**：`abort` 之后 pi 仍会继续发送队列里的消息，所以 Radian 按停止时先 `clear_queue`，把排队的文字放回输入框（和 TUI 的 Esc 一样）。队列卡片上的"Edit"也是 `clear_queue`，对应 TUI 的 ⌥↑。
   - pi 的队列只返回文字，排队消息里附带的图片在取回时会丢失。
4. **同一个会话被两边同时写**：pi 打开会话时把文件读进内存，之后每条新记录追加到文件末尾，没有文件锁。TUI 和 Radian 同时用一个会话时，文件不会坏，但会话树上会各自长出一条分支，谁都看不到对方的消息。Radian 的做法：
   - **按记录 id 判断外部写入**：监听自己打开的会话文件。变化时先读出新增记录的 id，再用 `get_entries` 问自己的 pi 知道哪些记录；文件里有、而自己的 pi 不知道的，就是别人写的。先读文件再问 pi，这个顺序保证自己刚写的记录不会被误判。
   - **空闲时原地重新加载**：重启 pi 加载同一个会话文件，agentId 不变（草稿和选中状态都保留），对话流换成最新内容，并提示"已重新加载"。
   - **运行中先提示，这一轮结束后再重新加载。**两边在这期间各自写下的内容，都作为分支留在会话文件里；分支导航是第二阶段的功能。
   - **限制**：只能保护 Radian 这一侧。Radian 写入时，TUI 那边不会察觉，仍然停留在旧状态。
5. **手动压缩只在空闲时提供**：pi 的 `compact` 会先中止正在运行的一轮。`/compact [说明]` 是 TUI 内置命令，RPC 的 `prompt` 不认，所以 Radian 在输入框里识别它，改用 `compact` 命令执行。压缩成功后 `get_session_stats` 的上下文用量是 null，要等下一次回复才重新计数，面板照实显示。
6. **分支切换靠 Radian 自带的桥接扩展**：pi 的 RPC 只能读树（`get_tree`），不能切换当前分支；TUI 的 `/tree` 用的是只有扩展能调用的 `ctx.navigateTree`。所以 Radian 启动 pi 时加上 `-e radian-bridge.js`，这个扩展只注册一个内部命令 `radian-navigate`，结果用 `setStatus("radian-bridge", …)` 回传，主进程消费掉，不显示给用户。
   - 每次切换前用 `get_commands` 确认桥接命令确实加载了（按路径核对）。没加载时绝不发送 `/radian-navigate …`，否则这段文字会被当成普通消息发给模型。
   - 界面：用户消息下方的 ‹ 1/2 › 在"同一处发出的不同版本"之间切换，切到该版本最新的位置；铅笔按钮编辑消息：回到这条消息之前，原文放回输入框，发出后成为新的版本。
   - 会话树总览（标题栏按钮）：按用户轮次显示整棵树，只在分叉处缩进，当前分支实心标出。选中一轮可以"在这条回复之后继续"或"编辑这条消息"，并可勾选"给离开的分支生成摘要"（调用模型，可填说明）。‹ › 快速切换不生成摘要。
   - 不生成摘要的切换只改 pi 内存里的位置，不写文件；下一条消息发出前 pi 重启就会回到文件末尾的分支（TUI 也一样）。所以这期间 Radian 不做空闲回收。
   - pi 官方加上对应的 RPC 命令后，删掉桥接扩展。
7. **登录和凭据完全交给 pi**，Radian 不存 API key。
8. **新建对话先有界面、后起 pi**：侧栏 New 和项目行的 + 打开 New 界面，选文件夹（最近的项目、Open folder…、No folder）、模型和思考程度，发出第一条消息时才启动 pi。
   - No folder 和 Claude Code 一样，每个会话在 `<userData>/scratch/scratch-YYYY-MM-DD-xxxxxx` 得到一个新的空目录，发送时才创建；侧栏把这些会话归到一组 "No folder"。
   - 默认模型和思考程度直接读 pi 的用户级 settings.json（`defaultProvider`/`defaultModel`/`defaultThinkingLevel`、`modelThinkingLevels`），不起 pi。项目级 `.pi/settings.json` 要先信任项目才生效，所以不读，这里只是预览：用户不改选择时 Radian 什么都不传，由 pi 自己决定。
   - 模型和命令列表要靠 pi（模型目录、凭据、扩展都在 pi 里），临时起一个 `pi --mode rpc --no-session` 查询，从不借用别的项目正在运行的 pi。
   - 用户改了模型或思考程度：pi 启动、会话已显示后，用 `set_model`/`set_thinking_level` 应用（不用 `--model`，它是模糊匹配，还把 `:` 当思考程度），应用完之前输入框锁住。第一条消息没发出去（启动失败、模型应用失败、模型不能看图）时草稿不丢：用户还在就留在原处，离开了就带着原文件夹回到 New 界面；New 上已有别的草稿时单独列出，绝不合并到另一个项目的草稿里。
9. **`/` 菜单**：列出 `get_commands` 返回的扩展命令、提示词模板和 skill，选中后填入 `/名称 `，发出由 pi 执行。pi TUI 的内置命令走 RPC 不生效，只列 Radian 自己能执行的：`/compact`、`/name`（`set_session_name`）、`/model`、`/thinking`、`/new`、`/login`；pi 有同名命令时让给 pi。桥接扩展的内部命令不显示。New 界面只列用户级命令。
10. **`@` 文件提示照搬 pi 编辑器的规则**（pi-tui autocomplete）：用 pi 自己装的 `fd`（`~/.pi/agent/bin/fd`，遵守 .gitignore），当前目录一层加递归模糊搜索，按文件名打分取前 20；输入里带 `/` 就在那个目录下找。发出去仍是纯文本 `@路径`，模型自己用工具读文件。fd 路径在启动时找一次（读登录 shell 环境很慢）；结果只在和当前输入一致时显示，搜索中 Enter 不发送。
11. **自动压缩阈值由 pi 执行**。Radian 把用户选项和自己写入的模型值（按 pi 设置文件分开记，换过 `PI_CODING_AGENT_DIR` 也能清干净）记在 `<userData>/settings.json`，用 pi 的同一把锁更新用户级 `settings.json` 的 `compaction.modelOverrides`。Radian 只提前压缩，保留用户自设的模型值。启动和登录后会重新应用，pi 文件变化后，有会话文件的空闲进程原地重启，运行中的等到这一轮结束。设置重载没有外部修改提示。
   - 界面照 Claude Code：用量到阈值前 20k（小窗口按 15%）才显示"N% until auto-compact"和 Compact 按钮，平时只显示进度条和阈值刻度；`/compact` 随时可用。面板的阈值按这个 pi 启动前读到的设置计算（pi 只在启动时读设置），改了设置、会话还没重启时，显示的仍是它实际在用的旧值。
   - 限制：项目级 `.pi/settings.json` 不在计算之内（项目里更严的 reserve 会被用户级的模型值盖过，面板显示的阈值也不含项目设置）；只由项目扩展注册的模型不在模型列表里，不会被写入。见"待确认"。

12. **包管理（侧栏 Extensions）只管 pi 的用户级设置**，参照 VS Code 扩展面板：Installed 列出已装的包，整包开关、删除；Browse 浏览 pi 包市场并安装。
   - 列表：pi 的包解析规则（来源、筛选、作用域、哪些资源实际加载）只在 pi 里，所以由桥接扩展的内部命令 `radian-packages` 调用 pi 公开导出的 `DefaultPackageManager.resolve()` / `listConfiguredPackages()`，和 `pi config` 用的是同一套。查询进程用 `--no-extensions` 启动，并设 `PI_OFFLINE=1`：RPC 启动时 pi 会自动安装缺失的包，列表绝不能触发安装。没装上的包由桥接标出，pi 下次正常启动时会自己装。
   - 开关：pi 没有非交互的开关命令，`pi config` 是 TUI。Radian 按 pi 文档写明的格式，用 pi 的同一把锁改用户级 `settings.json` 的 `packages`：关 = 对象形式且 extensions/skills/prompts/themes 都是 `[]`；开 = 还原成字符串 source。所以重新打开会丢掉用户在 `pi config` 里对单个资源的筛选，界面对这类包标"Custom selection"并说明。包以外的资源（`~/.pi/agent/extensions` 等）只展示，开关仍在 `pi config`。
   - 安装和删除直接运行 pi 的公开命令 `pi install npm:<名称>`、`pi remove <source>`（参数数组，不经 shell）；安装只接受合法的 npm 包名，删除和开关只接受当前列表里的 source。同一时间只跑一个改动。
   - 市场数据：pi.dev/packages 还没有公开 API（`/api/*` 保留），它列的是 npm 上带 `pi-package` 关键词的包。Radian 在主进程查 npm 官方搜索接口（`keywords:pi-package`），排序和数量与 pi.dev 不完全一致，页面上给出 pi.dev 链接。安装前的确认框提醒包会以用户的权限运行代码。
   - 每次改动后调 `reloadForSettings()`：空闲会话原地重启加载新的包，运行中的等这一轮结束；New 界面的命令列表重新读取。
   - 更新检测照 pi 终端版启动时的做法：桥接内部命令 `radian-package-updates` 调 pi 的 `DefaultPackageManager.checkForAvailableUpdates()`（npm 和 git 来源，跳过本地路径和锁定版本），只取用户级；npm 包再用 pi 的 `getLatestNpmVersion` 取目标版本，取不到就只标"有更新"。查询进程同样带 `PI_OFFLINE=1` 启动、绝不安装，只在检查那一步去掉（用户自己设了离线就不去掉）。启动时、每 6 小时、打开 Extensions 页（5 分钟内查过就跳过）和点 Refresh 时检查，失败不提示；侧栏 Extensions 显示可更新数。
   - 更新运行 `pi update --extension <source>` / `pi update --extensions`，都带 `--no-approve`（只动用户级包；`--extension` 让 source 不会被当成 pi 自身的 `self`/`pi`）。更新会逐个进行，失败时也可能已改了一部分，所以失败也重载会话；结束后重新检查，以 pi 的实际结果为准。

13. **worktree 并行会话照搬 Claude Code 的做法**。每个会话本来就有自己的 pi 进程，worktree 解决的是同一个仓库里的并行会话会改到对方文件的问题。
   - New 界面选中的文件夹在 git 仓库里时，显示 Worktree 开关，按文件夹分别记住开关状态。打开后，发出第一条消息时由主进程（`src/main/git/worktrees.ts`）建 worktree，再在里面启动 pi：路径 `<主仓库>/.radian/worktrees/<slug>-<6hex>`，分支 `radian/<同名>`，slug 取首条消息的前几个词。`.radian/worktrees/` 会写进主仓库的 `.git/info/exclude`，所以主工作区的 `git status` 看不到它。
   - 基点：先 `git fetch origin <默认分支>`（限时 15 秒），用 `origin/<默认分支>`；没有 origin、离线或超时就退回主工作区的 `HEAD`，标题栏的分支图标变成警告色，悬停显示原因。主工作区里没提交的改动不会带过去。
   - 仓库根目录有 `.worktreeinclude` 时，把其中列出、并且确实被 gitignore 的文件（如 `.env`）复制进新 worktree，和 Claude Code 一致。新 worktree 的基点也必须忽略这个文件才复制（比如忽略规则还没提交时就不复制），免得 `git add .` 把它提交进去。
   - pi 启动失败时，强制删掉刚建好、还没用过的 worktree 和分支。这是唯一用 `--force` 的地方。
   - 会话索引读每个 cwd 的 `.git` 文件（不启动 git 进程），识别出 linked worktree 后，把会话归到主仓库下，会话行显示分支图标。Claude Code 或用户自己建的 worktree 也会这样归组。
   - 删除会话时，如果它在 Radian 建的 worktree 里，并且没有别的会话用这个目录或其中的子目录，对话框默认勾选"同时删除 worktree"。删除时执行不带 `--force` 的 `git worktree remove`，有改动就失败，并显示 git 的原话。git 会直接删掉被忽略的文件，所以先检查 `.worktreeinclude` 带进来的文件（如 `.env`）：改过或新增的就不删 worktree。分支始终保留。
   - 限制：pi 按路径记录项目信任，新 worktree 没有信任记录，所以项目级 `.pi/extensions` 不会加载（RPC 模式的既有行为，需要时在 TUI 里信任）。
14. **内置终端**：右侧边栏参照 Claude Code 的 side pane，只放工具标签：顶部一行是当前会话的终端标签和 +，右边是展开（盖住对话区）和关闭按钮。边栏关着时，开关在标题栏最右边；开着时，开关移到边栏自己的标题行。⌘J 打开（没有终端就先开一个）或关闭。宽度可以拖动左边缘调整，窗口变小时对话区至少留 420px。会话信息（环境、上下文、费用）由标题栏的列表图标开关，和 Claude Code 一样：右侧边栏关着时，停靠在对话区右侧（标题栏下面）；开着时，改成浮在对话区上的卡片。上下文和费用各折叠成一行摘要，点开看明细。窗口标题栏的开头（macOS 红绿灯的留白 + 侧边栏开关，`window-lead.tsx`）是普通内容，不是浮层：侧边栏开着时，开关在侧边栏顶行的最右端（离开红绿灯）；关着时，紧跟红绿灯，放在最左边的那个标题栏（对话、扩展页，或展开的右侧边栏）。Windows/Linux 没有红绿灯，留白为 0；以后在 Windows 上用 `titleBarOverlay` 时，最右边的标题栏还要给系统窗口按钮留出位置。主进程（`src/main/terminals/shell-terminals.ts`）用 node-pty 起用户的登录 shell（`$SHELL -l`），cwd 只接受某个已列出会话或已打开 agent 的工作目录，最多同时开 16 个。
   - 终端按会话分标签（会话有文件后以文件为键，pi 空闲关闭后重开也不丢）。所有标签的 xterm 一直挂载，只隐藏看不见的，所以切换会话不需要回放输出。shell 的生命周期和 pi 进程无关：标签关闭、会话删除、窗口关闭或退出应用时才结束。

## Renderer

### 布局

参考 Claude Code 桌面端的三栏布局，只借鉴结构和交互，不复制它的品牌和视觉：

| 区域 | 内容 | 数据来源 |
|---|---|---|
| 左侧栏 | 新建会话、搜索、Extensions（包管理）；会话按项目（cwd）分组 | SessionIndex。pi 的会话目录本身就按 cwd 分好了 |
| 中间 | 标题栏、对话流、底部输入框（模型和思考程度选择器放在输入框下方） | RPC 事件；`set_model`、`set_thinking_level` |
| 会话信息卡片 | 环境（pi 版本和路径、文件夹、worktree 分支）、上下文用量、费用 | PiLocator；`get_session_stats` |
| 右侧边栏 | 终端标签 | node-pty |

两侧面板都能收起。配色跟随系统的浅色或深色模式。

### 状态与渲染

- 每个会话一份状态（`src/renderer/agents/reduce.ts`），由 RPC 事件归约而来：完成的消息、正在流式生成的助手消息（按 `contentIndex` 拼接增量，`*_end` 和 `message_end` 时换成权威内容）、正在执行的工具、队列。归约是纯函数，有单元测试。
- 对话流的行（`src/renderer/agents/rows.ts`）按正文分隔活动。每段活动中，连续调用同一工具时合并为一组，思考片段统一收起。工具结果合并进对应的步骤。
- 活动时间线（`src/renderer/components/conversation/activity.tsx`）显示当前操作和计时，完成后显示分组摘要。长列表优先展示最近三项，并保留更早的失败项、执行中的步骤和手动展开项。单步详情按需渲染。展开状态由当前对话持有，滚动移出可视区后仍能恢复。
- 运行中发消息用 `steer`（插话）；输入框处理输入法组字时的回车，不会误发。
- 消息列表用虚拟滚动，流式输出时自动贴底，用户往上翻历史时不跳动。
- 分支用树形导航器展示，对应 `get_tree`、`fork`、`clone`，不做成消息底下的版本切换按钮。
- 扩展弹窗做成应用内的一等组件，不用系统对话框。

### 专用库

| 场景 | 选型 |
|---|---|
| 消息列表虚拟滚动 | react-virtuoso |
| 流式 Markdown | Streamdown |
| 代码高亮 | Shiki |
| 工具调用的 diff | CodeMirror 6 + `@codemirror/merge` |
| 命令面板和斜杠命令 | cmdk（shadcn 的 Command 组件），对接 `get_commands` |
| 可拖动分栏 | react-resizable-panels（shadcn 的 Resizable 组件） |
| 通知 | sonner |
| 内置终端 | xterm.js + node-pty |

## 分阶段计划

1. **最小可用** ✅：找到 pi 并检查版本、会话列表（读磁盘）、打开或新建会话、流式对话、中止、插话、追加（follow-up）、图片消息、切换模型和思考程度、TUI 双写检测。
2. **第二阶段**：扩展弹窗和状态栏 ✅、token 和费用统计 ✅、手动压缩 ✅、分支切换和编辑消息 ✅。工具调用的 diff 视图 ✅（`@pierre/diffs`：编辑用 pi 结果里的 `patch`，运行中或失败时用参数里的替换，写入显示文件内容）。会话树总览和切换时生成摘要 ✅。
3. **第三阶段** ✅：内置终端、用 git worktree 并行跑多个会话（见"关键运行规则"第 13、14 条）。

## 待确认

- ~~**登录**~~：已定。pi 的 RPC 没有登录命令，公开入口只有 `pi auth login <服务商> [--api-key | --no-browser]`（pi 1.5.1 起才有），而且它要求真实终端。Radian 用 node-pty 开一个伪终端运行这个官方命令，界面用 xterm.js 显示：浏览器登录、不用浏览器的设备码/复制码登录（"Sign in with a code instead"）、粘贴 API key。pi 低于 1.5.1 时对话照常可用，只有登录提示需要升级 pi 或改用 TUI 的 `/login`。
  - 和 `/login` 的差别：`pi auth login` 不加载扩展，所以由扩展提供登录的服务商不列出（仍可手动输入 id）；登录 Radius 时它会不经询问改写全局 mcp.json 里的 Radius MCP 配置，界面在 Radius 一行注明。pi 退出码为 0 只说明凭据已保存，模型目录刷新失败时它只在终端里提示，所以界面只说"已保存登录"，终端输出在结束后保留。
  - 服务商列表由桥接扩展的内部命令 `radian-providers` 提供（只用扩展的公开接口：`modelRegistry.getAll/getProvider/getProviderAuthStatus`）；没有打开的会话时，临时起一个 `pi --mode rpc --no-session` 查询后关闭。
  - 界面只能启动 `pi auth login`，不能运行任意命令；服务商 id、方式、终端尺寸和输入都在主进程严格校验。凭据由 pi 写入它自己的 auth.json，Radian 不读不存。
  - 入口：模型选择菜单底部"Sign in to a provider…"、输入框的 `/login`。node-pty 和内置终端共用（`src/main/terminals/pty-session.ts`）。
- ~~**最低支持的 pi 版本**~~：已定为 1.0.0。`pnpm probe:pi <pi 的 dist/cli.js>`（scripts/probe-pi.mjs）用本地模拟模型、临时配置目录，把 Radian 用到的 RPC 功能逐项跑一遍：启动、模型列表、运行和事件、图片、工具调用、插话/追加/清空队列/中止、用量统计、`get_entries`、桥接扩展加载和切换分支、扩展对话框、压缩。1.0.0 和 1.7.0 全部通过；1.0.0 的 `agent_settled` 没有 `aborted` 字段（1.1.0 才加），Radian 不依赖它。1.0.0 之前的版本没有测。pi 发新版时重跑一次。
- **会话很多时的索引性能**：先做全量扫描，慢了再加缓存。
- **自动压缩和项目级设置（以后做）**：Radian 计算和写入阈值时只看 pi 的用户级设置。项目里配置了 `compaction` 或用扩展注册模型的用户，项目阈值可能被盖过或没被覆盖。要做时需要读已信任项目的 `.pi/settings.json`，按 pi 的合并规则算出有效值，或请 pi 在 RPC 里暴露有效的压缩设置。
- **预压缩（以后做）**：Claude Code 在用量到窗口约 80% 时，由客户端在后台先调一次模型生成摘要（服务端只下发开关和比例），到压缩阈值时直接换上，用户不用等。pi 的压缩在 pi 进程里执行，RPC 没有"交一份现成摘要"的入口；可行做法是在桥接扩展里提前生成，在 `session_before_compact` 里返回自定义的压缩结果。

- **项目级包和内置扩展（以后做）**：Extensions 面板只管用户级 `packages`。项目 `.pi/settings.json` 里的包要先信任项目才加载，暂不展示；pi 的内置扩展（`builtin:mcp` 等）的开关也还在 `pi config`。
- **市场数据源**：pi.dev 开放包目录 API 后，改用它（类型标签、排序和 pi.dev 一致）。

## 参考

- [RPC 模式](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/rpc.md)
- [RPC 命令](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/rpc-commands.md)
- [RPC 扩展 UI](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/rpc-extension-ui.md)
- [事件流](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/json.md)
- [会话文件格式](https://unpkg.com/@earendil-works/pi-coding-agent@1.7.0/docs/session-format.md)
