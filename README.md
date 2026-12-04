# Radian

[pi 编程 agent](https://github.com/badlogic/pi-mono) 的 macOS 桌面端。

Radian 不内置 agent，而是调用你自己安装的 `pi`，通过 `pi --mode rpc` 与它通信。会话直接读写 pi 在磁盘上的 JSONL 文件，所以和 pi TUI 共用同一套会话、配置、扩展和凭据：在终端里开的会话，打开 Radian 就能接着聊，反过来也一样。

> 状态：测试版（0.1.0-beta），目前只有 Apple Silicon Mac 的安装包。

## 功能

- **会话列表**：扫描 pi 的会话目录，按项目（工作目录）分组；TUI 新建或更新的会话会自动出现。
- **对话**：打开已有会话或新建会话，流式显示回复；运行中可以插话（steer）、中止，可以切换模型和思考程度。
- **工具调用折叠**：连续的工具调用和思考折叠成一行"活动"摘要，展开可看每一步的命令和输出。
- **扩展 UI**：pi 扩展发起的 select / confirm / input / editor 对话框，在应用内显示并把回答发回 pi；状态栏、小部件和通知也会显示出来。
- **和 TUI 同时使用**：检测到会话被另一个 pi 进程写入时，空闲时自动重新加载，运行中等这一轮结束再加载。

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

## 安装

从 [Releases](https://github.com/andrejzheng/radian/releases) 下载 `Radian-<版本>-arm64.dmg`，打开后把 Radian 拖进"应用程序"。安装包经过 Apple 签名和公证，有新版本时应用会自动下载，重启后生效。

## 运行要求

- Apple Silicon 的 Mac
- 已安装 [pi](https://github.com/badlogic/pi-mono) 1.0.0 或更新版本，并且已在终端里完成登录；在 Radian 里登录服务商需要 pi 1.5.1 或更新版本
- 从源码运行需要 Node 24（见 `.nvmrc`）和 pnpm

Radian 通过你的登录 shell 解析 `PATH` 来找 `pi`，nvm 等方式装的 pi 也能找到。

## 开发

```bash
pnpm install
pnpm start    # 开发模式启动
pnpm check    # 类型检查 + 单元测试 + 打包
```

用 Node 26 打包时，解压 Electron 那一步会静默退出，请用 Node 24。

`pnpm package` 和 `pnpm make` 生成的是临时签名（ad-hoc）的本地包，只能在本机用。

## 发布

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

## 路线图

1. **最小可用** ✅：会话列表、对话、中止、插话、追加、图片消息、切换模型和思考程度、TUI 双写检测、扩展对话框。
2. **第二阶段** ✅：分支树和分叉、工具调用的 diff 视图、token 和费用统计、压缩、在应用内登录服务商。
3. **第三阶段**：内置终端、用 git worktree 并行跑多个会话。

## 许可证

[MIT](LICENSE)
