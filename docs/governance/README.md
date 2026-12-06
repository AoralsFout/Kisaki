# Kisaki 架构地图

盘点以 `859312a` 为基线，模块依赖已按治理分支重新提取。领域词以 [CONTEXT.md](../../CONTEXT.md) 为准，设计取舍见 [ADR](../adr/README.md)，治理工作见 [进度与任务池](progress.md)。

## 运行入口与依赖方向

```mermaid
flowchart LR
  Native["Rust main / lib::run"] --> NativeRoot["Rust composition_root"]
  Native --> Bridge["57 个 Tauri 命令、事件与 Channel"]
  NativeRoot --> NativeState["AppPaths、WorkspaceGrants、ExecutionRegistry、SearchRequests、BackupBoot、TTS 连接池"]
  Bootstrap["Vue main.ts"] --> Root["前端 compositionRoot.ts"]
  Bootstrap --> Main["主窗口 App / startup"]
  Bootstrap --> Other["设置、日志与开发窗口"]
  Root --> Stores["Pinia Stores"]
  Root --> Adapters["基础设施、Agent、AI 与 TTS 适配器"]
  Main --> UI["Vue 组件"]
  Other --> UI
  UI --> Stores
  Stores --> Application["应用编排"]
  Adapters --> Application
  Adapters --> Stores
  Application --> Domain["领域与共享契约"]
  Adapters --> Bridge
  Tool["voice-upload-server"] --> Uploads["独立 Node 服务和本地上传目录"]
```

从当前 `src` 的 生产 TypeScript / Vue 模块提取静态导入、再导出、类型引用和可静态解析的动态导入。下表按第一层目录汇总边，组内引用省略。目录级双向边说明职责有交叉，文件级依赖图负责检测实际循环。

| 入口或目录 | 直接依赖的本地模块组 |
| --- | --- |
| `main.ts` | `App.vue`、`components`、组合根、`constants`、`i18n`、`infrastructure`、`utils` |
| `compositionRoot.ts` | `agent`、`application`、`infrastructure`、`stores`、`tts`、`utils` |
| `App.vue` | `ai`、`character`、`components`、`constants`、`passthrough`、`startup`、`stores`、`tts`、`utils` |
| `startup.ts` | `ai`、`character`、`passthrough`、`stores`、`tts`、`utils` |
| `components` | `agent`、`ai`、`application`、`character`、`constants`、`contextInspector`、`domain`、`i18n`、`infrastructure`、`passthrough`、`stores`、`tts`、`utils` |
| `stores` | `ai`、`application`、`character`、`constants`、`domain`、`utils` |
| `infrastructure` | `agent`、`ai`、`application`、`character`、`constants`、`domain`、`i18n`、`stores`、`tts` |
| `application` | `ai`、`domain`、`tts`、`utils` |
| `agent` | `application`、`character`、`constants`、`domain`、`infrastructure`、`utils` |
| `ai` | `application`、`constants`、`domain`、`infrastructure`、`utils` |
| `character` | `application`、`constants`、`domain`、`stores`、`utils` |
| `tts` | `application`、`constants`、`infrastructure`、`stores`、`utils` |
| `contextInspector.ts` | `ai`、`domain`、`stores` |
| `domain` | 无跨层本地依赖，架构检查约束依赖方向 |
| `i18n` | `constants` |
| `passthrough` | `constants`、`utils` |
| `utils` | `application`、`constants`、`infrastructure` |
| `constants.ts` | 无本地模块依赖 |

Rust 侧 `lib.rs` 注册命令、插件和窗口事件。下表列出生产模块间的主要直接依赖。平台能力由 Tauri 和各原生适配器提供。

| Rust 模块 | 主要本地依赖与职责 |
| --- | --- |
| `main`、`lib`、`composition_root` | 程序入口与注入。组合根构造应用路径、授权表、执行注册表、语音连接池、搜索注册表和备份恢复状态 |
| `app_paths`、`path`、`atomic_file` | 路径定位、受限路径解析和文档文件替换的底层能力 |
| `workspace_grants` | 依赖 `app_paths`，读取并持久化目录授权 |
| `command`、`fileio`、`backup` | 路径和授权依赖。文件工具还读取执行注册表。检查点备份由 `backup` 管理 |
| `character`、`pack`、`data`、`sessions` | 应用路径，部分角色入口使用受限路径解析。分别承担角色文件、角色包、用户备份与会话文件 |
| `log`、`tts` | 应用路径。前者管理日志读取与写入，后者承担原生缓冲及流式合成 |
| `cursor`、`screenshot`、`secure`、`tray`、`websearch` | 平台光标、截屏、系统密钥链、托盘及 HTTP 转发 |

## 状态、公开接口和存储

| 概念 | 权威来源与常用入口 | 契约与数据流 |
| --- | --- | --- |
| 对话回合与回合计 | `ConversationSession`、`ConversationRun`，由组合根装配 | `send`、`cancel`、投影和消息事实出口。ChatStore 保存界面状态，订阅事实与投影 |
| 会话、检查点与模型历史 | `SessionAggregate`、`SessionCollection`、`SessionApplicationService` | 会话 v2 时间线持久化。模型历史由时间线投影。实时与恢复请求共享图片契约、多模态正文和工具文本裁剪规则。运行时预算与滚动摘要在 `ChatContext` 中处理，摘要写回事实 |
| 会话仓储 | `SessionRepository`，组合根选择 `TauriSessionRepository` 或内存实现 | 主窗口写入 Tauri 会话文档，设置诊断直接读取保存快照。浏览器预览使用内存仓储 |
| 角色运行时与显示数据 | `CharacterRuntime` 和 Character Store 的只读列表投影 | 主窗口和 Agent 经角色端口消费外观。立绘与 Live2D 是两种真实渲染能力 |
| 角色编辑草稿 | `characterDraftSync`，经载入、修改、保存工作流操作 | 读取、创建与保存共享角色定义及版本。编辑器只接收 Live2D 动作、表情与动作组，原始模型和资源定位归渲染适配器。角色 JSON、提示词、图片和 Live2D 文件通过文件端口保存。角色包使用顶层 ID 目录和同 ID 的 v2 定义 |
| 模型工具协议 | `domain/tools/contracts.ts`、`domain/tools/ports.ts`、`assembleRoundToolList` | 注册表供清单按角色与授权筛选。用同一个有序清单发模型请求和做诊断 |
| 工具批准与执行 | `ApprovalGateway`、`ToolExecutionCoordinator`、原生 `WorkspaceGrants` 和 `ExecutionRegistry` | UI 订阅待决批准。命令和截屏开关撤回正在等待确认的批准，原生端校验授权和路径。文件回档使用检查点备份，原生执行输出通过事件 |
| 请求、超时与流协议 | `RequestExecutor`、`RequestError`、`serverSentEvents` | AI、搜索、天气、CosyVoice 音色查询共享执行策略。浏览器 fetch 和 Rust 搜索转发支持各自传输约束。对话信号经请求 ID 取消原生搜索 |
| 密钥与配置 | `SecretBackedSettings`、`localSettingsStore`、`secretStoreGateway` | AI、CosyVoice 与搜索配置通过版本化引用访问系统密钥链。配置提交成功时切换密钥引用 |
| 语音合成与播放 | `TtsPlaybackOrchestrator`、`TtsEngine`、两个 provider 与多种 sink | CosyVoice、GPT-SoVITS 各自适配协议。角色管理页注入音色查询、试听、取消与文件选择端口，试听经共享通道使用草稿选择和保存的服务凭据。原生 Channel 隔离流请求。WebView sink 按音频格式与角色能力选取 |
| 整库备份 | Rust 的备份事务与前端偏好白名单 | 设置暂存，重启后在主窗口提交角色、会话和偏好。事务中断时恢复原数据 |
| 日志和诊断 | `shared/log-schema-v2.json`、前端 logger、原生 `log.rs` | 共享日志条目 v2 契约，生成 TypeScript 声明和跨端样本。WebView 和 Rust 各自接收运行时日志 |
| 界面设计与偏好 | `styles/tokens.css`、`styles/ui.css`、`components/ui`、`i18n/locales` | Vue + Pinia + vue-i18n。视图保留窗口布局、焦点和局部表单状态。较旧的 WebView 使用系统滚动条 |
| 构建、发布与资产 | `.github/workflows/build.yml`、`scripts`、`characters/release-allowlist.json` | npm + Vite + TypeScript，Cargo + Tauri。CI 在 Windows、macOS、Linux 验证。tag 发布生成安装包、更新清单、校验和与角色包 |
| 音色克隆上传服务 | `voice-upload-server/server.js` 与其独立页面 | Node HTTP 服务，本地上传文件与 HTTP 下载，供需要可访问 URL 的语音克隆流程。桌面程序入口及发布 CI 无调用 |

## 自动验证

| 规则 | 检查入口 |
| --- | --- |
| 前端生产模块无循环、组合根入口唯一、领域向内依赖、应用远离 UI 和具体角色及 TTS 实现 | `npm test -- src/architecture.boundaries.test.ts`，由 CI 的前端测试执行 |
| 实时与恢复的模型正文、角色读写、工具权限存储键、会话成功保存后发布 | 对应模块的 Vitest 契约测试，随前端全量测试运行 |
| 原生状态从组合根管理、目录定位与命令契约 | `cargo test --locked --all-targets --manifest-path src-tauri/Cargo.toml` |
| 日志数据形状、TypeScript 类型和生产产物 | `npm run build`；此命令检查共享日志契约生成物，再执行 vue-tsc 和 Vite |
| 版本、待发布角色与分发清单 | `npm run release:preflight -- v0.3.0` |

## 保留的兼容约束

- Tauri 的命令注册、参数、事件、请求级 Channel、各 WebView URL 参数与按用户选择的窗口行为。
- v2 会话与日志、角色定义和独立角色包、用户备份、目录授权记录及支持的偏好键。
- 桌面原生能力与预览兜底分别由各适配器承担。Linux X11 与 Wayland 的窗口和截屏能力差异见项目说明。 [README](../../README.md)
- Windows 基线包含前端测试和构建、Rust 单元与架构测试。有真实窗口、密钥链、音频、截屏、上传实例或签名要求的验收需对应运行环境。 [原生验证记录](../testing/spec-24-validation.md)
