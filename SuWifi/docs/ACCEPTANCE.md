# 验收范围

## 默认自动化

在 SuVenir 总根依次执行以下命令。测试仅使用合成场景、可注入的原生替身和隔离临时目录。浏览器只访问本地测试资源，联编只生成与检查文件。

```powershell
npm run suwifi:verify
npm run suwifi:test:e2e
npm run suwifi:test:preview
npm run suwifi:desktop:build
node SuKit/scripts/check-ui-boundaries.mjs --project SuWifi
node SuWifi/scripts/check-service-deps.mjs
cargo clippy --manifest-path SuWifi/Cargo.toml --workspace --all-targets --locked -- -D warnings
cargo fmt --manifest-path SuWifi/Cargo.toml --all --check
```

| 层次 | 通过条件 |
| --- | --- |
| 领域规则与 IPC | TS 和 Rust 测试通过。14 个命令、请求包装、枚举、错误和主窗口权限匹配，拒绝无关字段与任意诊断路径 |
| 核心与原生替身 | N01–N48 相关规则、协议、虚拟时钟、取消、代次冲突、故障注入和回滚测试通过 |
| 文件与日志 | 缺失、零字节、读取失败可区分。锁冲突时事件照常追加，1 MiB 边界、截断及事务查找正确 |
| 开发页与 Web 预览 | 无头 Chromium 验证白名单、草稿隔离、模拟部署、诊断、主题、键盘、弹窗焦点和多尺寸布局 |
| 桌面静态资源 | 无宿主时显示启动错误。模拟 IPC 可读取偏好并降级处理缺少无线组件。产物不包含 Mock 场景 |
| 构建边界 | SuKit 边界零违规。服务依赖不含 GUI 框架。双 EXE 为同版本 x64 Windows 子系统程序，无静态 WLAN API 导入 |

工具入口见 [构建说明](BUILD.md)，原生测试位于 [tests/native](../tests/native)。不要将静态 PE 检查、替身测试或浏览器通过解释为真实设备已通过。

## 授权隔离环境人工验收

以下项目不在默认门禁中。使用具备备用访问方式的 Windows x64 测试机、测试账户、独立网卡和获准网络，分别记录系统版本、双 EXE 版本、复现步骤和结果。诊断附件应脱敏。

| 项目 | 目标机检查 |
| --- | --- |
| 窗口 | 原生标题栏、初始隐藏与首屏展示、工作区居中、跨屏 DPI、小屏滚动、键盘焦点、系统高对比度和主题持久化 |
| 部署 | 同账户和其他管理员 UAC、拒绝授权、并发窗口代次冲突、目录与文件所有者、受保护 DACL、重解析点拒绝、服务镜像路径及版本 |
| SCM | 启停 Pending、自动启动、故障重启、错误 1072、Session 0 无人登录守护、停机超时、部署失败及回滚恢复 |
| 无线 | 缺组件、服务停止、定位权限、网卡热插拔、个人及企业机器凭据、身份变化、射频开关和睡眠唤醒 |
| 探测 | 逐接口核实源 IP、路由、DNS 和双栈路径，验证链路本地 DNS、有效及错误证书、SNI、门户响应、仅局域网保底与公网恢复 |
| 生命周期 | 关闭窗口后已授权部署能独立完成。卸载保留当前连接、配置与日志。可选 NSIS 另行验证安装、升级和卸载 |
| 资源 | 实测服务加载模块和工作集，稳定工作集目标不超过 20 MB。观察多轮恢复后的私有字节、句柄、GDI/USER 和扫描通知。窗口重复创建销毁 10 次，菜单及弹窗预热后操作 20 轮，检查持续增长和残留监听器 |

真实无线连接、系统服务变更、安装目录写入、签名发布与原生前台交互均需独立授权。
