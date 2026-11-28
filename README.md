# Radian

[pi 编程 agent](https://github.com/badlogic/pi-mono) 的桌面端。

Radian 调用用户自己安装的 `pi`，通过 `pi --mode rpc` 与它通信，直接读写 pi 在磁盘上的会话文件，所以和 pi TUI 共享同一套会话、配置、扩展和凭据。

- 架构与已定决策：[docs/architecture.md](docs/architecture.md)
- 状态：设计阶段，尚无代码。
