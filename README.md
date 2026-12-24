<div align="center">

<img src="assets/icon.svg" width="112" alt="Radian 图标">

# Radian

[pi 编程 agent](https://github.com/badlogic/pi-mono) 的 macOS 桌面端

[![Release](https://img.shields.io/github/v/release/andrejzheng/radian?include_prereleases&label=release)](https://github.com/andrejzheng/radian/releases) [![Downloads](https://img.shields.io/github/downloads/andrejzheng/radian/total)](https://github.com/andrejzheng/radian/releases) [![Platform](https://img.shields.io/badge/platform-macOS%20(Apple%20Silicon)-black?logo=apple)](https://github.com/andrejzheng/radian/releases) [![License](https://img.shields.io/github/license/andrejzheng/radian)](LICENSE) [![Stars](https://img.shields.io/github/stars/andrejzheng/radian?style=flat)](https://github.com/andrejzheng/radian/stargazers)

[下载](https://github.com/andrejzheng/radian/releases) · [功能](#功能) · [工作方式](#工作方式) · [开发](#开发) · [架构文档](docs/architecture.md)

<img src="docs/images/conversation.png" alt="Radian 的对话界面：左侧按项目分组的会话列表，中间是对话和折叠的工具调用，右侧是上下文用量和费用" width="900">

</div>

Radian 不内置 agent，而是调用你自己安装的 `pi`，通过 `pi --mode rpc` 与它通信。会话直接读写 pi 在磁盘上的 JSONL 文件，所以和 pi TUI 共用同一套会话、配置、扩展和凭据：在终端里开的会话，打开 Radian 就能接着聊，反过来也一样。

> [!NOTE]
> 测试版（0.2.0-beta），目前只有 Apple Silicon Mac 的安装包。

## 功能

- **会话列表**：扫描 pi 的会话目录，按项目（工作目录）分组；TUI 新建或更新的会话会自动出现。可以在侧栏里重命名、删除会话。
- **新建会话**：选文件夹、模型和思考程度，输入 `/` 弹出 pi 的命令和扩展命令。
- **对话**：流式显示回复；运行中可以插话（steer）、排队追加、中止，可以发图片，随时切换模型和思考程度。
- **活动时间线**：连续的同类工具调用合并显示，思考内容单独收起。展开长列表时优先显示最近步骤和失败项，点开单步可看完整命令、输出和文件 diff。
- **分支树**：按轮次查看整个会话树，切换分支，从某条回复之后继续或编辑旧消息，可以给离开的分支生成摘要。
- **用量和压缩**：右侧显示上下文占用、token 和费用；可以手动压缩，也可以设自动压缩阈值。
- **扩展管理**：查看已安装的 pi 包，整包启用、停用或删除；浏览 [pi 包市场](https://pi.dev/packages)，一键安装。
- **扩展 UI**：pi 扩展发起的 select / confirm / input / editor 对话框在应用内显示，状态栏、小部件和通知也会显示出来。
- **登录服务商**：在应用内完成 pi 的服务商登录，不用切回终端。
- **worktree 并行会话**：新建会话时打开 Worktree 开关，会话会在独立的 git worktree 里运行（`.radian/worktrees/`，分支 `radian/…`）。同一个仓库可以同时跑多个会话，互不改到对方的文件。删除会话时可以一并删掉干净的 worktree。
- **内置终端**：和 Claude Code 一样在右侧边栏里，顶部一排终端标签，按 ⌘J 或标题栏右侧的按钮打开，可以展开占满窗口。会话信息（环境、上下文用量、费用）从标题栏的列表图标打开：右侧边栏关着时停靠在对话区右侧，开着时浮在对话区上。终端的工作目录就是会话所在的目录，worktree 会话就是那个 worktree。每个会话有自己的终端标签，切换会话后再回来，终端内容都还在。
- **和 TUI 同时使用**：检测到会话被另一个 pi 进程写入时，空闲时自动重新加载，运行中等这一轮结束再加载。

<table>
  <tr>
    <td width="50%"><img src="docs/images/diff.png" alt="展开的文件编辑，显示带语法高亮的 diff"></td>
    <td width="50%"><img src="docs/images/extensions.png" alt="Extensions 页面，浏览并安装 pi 包"></td>
  </tr>
  <tr>
    <td align="center">工具调用里的文件 diff</td>
    <td align="center">浏览和安装 pi 包</td>
  </tr>
</table>

## 安装

从 [Releases](https://github.com/andrejzheng/radian/releases) 下载 `Radian-<版本>-arm64.dmg`，打开后把 Radian 拖进"应用程序"。安装包经过 Apple 签名和公证，有新版本时应用会自动下载，重启后生效。

### 运行要求

- Apple Silicon 的 Mac
- 已安装 [pi](https://github.com/badlogic/pi-mono) 1.0.0 或更新版本，并且已在终端里完成登录；在 Radian 里登录服务商需要 pi 1.5.1 或更新版本

Radian 通过你的登录 shell 解析 `PATH` 来找 `pi`，nvm 等方式装的 pi 也能找到。

## 工作方式

```
Radian（Electron）
  Renderer  会话列表 / 对话流 / 扩展弹窗
  Main      找到 pi、索引会话文件、为每个打开的会话起一个 pi 子进程
     │  stdin/stdout JSONL
pi --mode rpc（你安装的 pi）
     │
~/.pi/agent/sessions/**.jsonl（和 TUI 共用）
```

- 不打包 pi，也不依赖 pi 的 npm 包，跟着你本机的 pi 版本走。
- 登录和 API key 完全交给 pi，Radian 不存任何凭据。

架构和已定决策见 [docs/architecture.md](docs/architecture.md)。

## 开发

需要 Node 24（见 `.nvmrc`）和 pnpm。

```bash
pnpm install
pnpm start    # 开发模式启动
pnpm check    # 类型检查 + 单元测试 + 打包
```

用 Node 26 打包时，解压 Electron 那一步会静默退出，请用 Node 24。

`pnpm package` 和 `pnpm make` 生成的是临时签名（ad-hoc）的本地包，只能在本机用。

<details>
<summary>发布正式包</summary>

正式包用 Developer ID 签名并经过公证，需要先准备两样东西（每台机器做一次）：

1. 登录钥匙串里有 `Developer ID Application` 证书（Xcode → Settings → Accounts → Manage Certificates → + → Developer ID Application）。
2. 公证凭据保存为钥匙串配置 `radian-notary`：

   ```bash
   xcrun notarytool store-credentials radian-notary --apple-id <Apple ID> --team-id <Team ID>
   ```

然后改 `package.json` 里的版本号，运行：

```bash
pnpm release
```

产物在 `out/make/`：DMG 给用户安装，zip 给自动更新用。新建 tag 为 `v<版本号>` 的 GitHub Release，两个文件都上传。自动更新通过 [update.electronjs.org](https://github.com/electron/update.electronjs.org) 读取 GitHub Releases，标记为预发布（pre-release）的版本不会推送给用户。

</details>

## 路线图

- [x] **最小可用**：会话列表、对话、中止、插话、追加、图片消息、切换模型和思考程度、TUI 双写检测、扩展对话框
- [x] **第二阶段**：分支树和分叉、工具调用的 diff 视图、token 和费用统计、压缩、在应用内登录服务商、扩展管理
- [x] **第三阶段**：内置终端、用 git worktree 并行跑多个会话

## 参与贡献

欢迎提 [Issue](https://github.com/andrejzheng/radian/issues) 报告问题或提建议，也欢迎 Pull Request。较大的改动建议先开 Issue 讨论方向。提交前请跑一遍 `pnpm check`。

## 致谢

- [pi](https://github.com/badlogic/pi-mono)：Radian 背后真正干活的 agent
- [Electron](https://www.electronjs.org/)、[React](https://react.dev/)、[Base UI](https://base-ui.com/)、[shadcn/ui](https://ui.shadcn.com/)、[Tabler Icons](https://tabler.io/icons)

## Star 趋势

<a href="https://www.star-history.com/#andrejzheng/radian&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=andrejzheng/radian&type=Date&theme=dark">
    <img alt="Star 趋势图" src="https://api.star-history.com/svg?repos=andrejzheng/radian&type=Date" width="600">
  </picture>
</a>

## 许可证

[MIT](LICENSE)
