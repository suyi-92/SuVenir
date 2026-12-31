# SuWifi 开发约定

继承 [SuVenir 总根约定](../AGENTS.md)。仅在 `main` 工作。

- 界面从 SuKit 包根及 `lucide-react` 导入组件与图标，在 `suwifi` 层使用公共令牌。桌面端采用无边框自绘标题栏（`decorations: false` + `@sukit/workbench` `WindowTitlebar`），与主界面共用单一 WebView2 合成树与全窗模态遮罩。应用图标源自 `SuIcons` 仓库 `suwifi` 条目（`assets/windows/suwifi.ico` 与 `assets/png/{32,256}/suwifi.png`），不在应用目录内手绘不一致的替代图标。
- **交互几何零位移（硬性约束）**：除非用户明确要求，点击表头排序、重置列、勾选守护、点击「检测网络」、刷新网卡或手动连接时，工具栏控件、各列标题文字（含右对齐「信号」列）、行内信号柱/操作槽以及右侧三张观测卡片（当前关联 / 手动检测 / 断网检测策略）的几何坐标必须保持 `0 px` 偏移——排序箭头与缓存圆点须固定预留槽位、表头保持恒定字重、工具栏按钮常驻不动态插拔或换行、手动检测结果区锁定固定双行高度。
- **非必要不使用常驻状态（硬性约束）**：保存/卸载完成、手动切网、添加或忘记网络、取消授权等操作回执统一采用不挤压 `.workspace` 高度的轻量浮层通知（自动消退 + `×` 手动关闭），禁止在主列表下方长期挂置常驻状态条。
- `src/runtime/contracts.ts` 定义前端合同。更改配置字段或判据时同步更新 `crates/suwifi-core` 和 [共享向量](tests/fixtures/domain-vectors.json)。Rust 负责最终校验。
- 仅桌面端依赖 Tauri。服务、Win32 适配与核心的依赖树均须保持无 GUI。无线元数据只保留准入与身份事实，禁止读取或落盘保存无线密钥；桌面新增附近个人网络仅在内存一次性提交 `WlanSetProfile` 并即时清零内存缓冲。
- 测试放在 `tests/`，使用合成值和隔离的无头浏览器。临时材料放在 `.local/`。禁止用开发机的无线、服务、注册表或真实用户配置进行验收。
- 在总根运行 `npm run suwifi:verify` 和 `node SuKit/scripts/check-ui-boundaries.mjs --project SuWifi`。页面变更另跑 `npm run suwifi:test:e2e` 与 `npm run suwifi:test:preview`。

## 原生集成与交付

- IPC 变更同步核对 `src/runtime/tauri.ts`、`src-tauri/src/commands.rs`、`src-tauri/build.rs`、`src-tauri/src/lib.rs` 和 `src-tauri/capabilities/main.json`。只授权本地主窗口。保留类型化请求与错误，禁止前端提交任意路径、命令行或服务名。
- 手动切网仅通过 `connect_profile` 请求所选网卡的已保存配置。原生端复核权限与开放授权，守护准入和草稿保持独立。自动化测试只用模拟 IPC 和替身 WLAN 函数表。
- 桌面关闭按钮默认隐藏至托盘。直接退出和托盘彻底退出须保护跨卡草稿与在途部署。销毁时移除图标，服务不依赖托盘。诊断抽屉默认打开状态摘要，失败事务直接定位部署诊断。
- 只读请求按任务类型、网卡、代次和序号淘汰迟到结果。阻塞调用放在后台执行。窗口关闭时取消读取，已授权的部署器自行完成事务或回滚。
- 配置检查保留缺失、零字节与读取失败的区别。以磁盘配置核对代次和状态阈值。提权后再次核验准入与目录安全，未确认停机时禁止覆盖运行文件。
- 使用 `npm run suwifi:desktop:build` 联编并核对版本、PE 和配套文件。服务依赖守卫必须通过。不要提交 `target/`、`dist/`、`src-tauri/staged/` 和自动生成的权限文件。
- 参照 [构建](docs/BUILD.md) 和 [验收](docs/ACCEPTANCE.md) 运行全套门禁。真实部署、前台原生窗口、服务启停、无线切换及联网另需授权的隔离测试环境。交付报告区分编译、无头预览与原生实测。
