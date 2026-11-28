# Radian

[pi 编程 agent](https://github.com/badlogic/pi-mono) 的桌面端。

Radian 调用用户自己安装的 `pi`，通过 `pi --mode rpc` 与它通信，直接读写 pi 在磁盘上的会话文件，所以和 pi TUI 共享同一套会话、配置、扩展和凭据。

- 架构与已定决策：[docs/architecture.md](docs/architecture.md)
- 状态：骨架阶段。已有三栏界面外壳，能找到用户安装的 pi 并检查版本，还不能对话。

## 开发

需要 Node 24（见 `.nvmrc`）和 pnpm。用 Node 26 打包时，解压 Electron 那一步会静默退出。

```bash
pnpm install
pnpm check    # 类型检查 + 单元测试 + 打包
pnpm start    # 开发模式启动
```
