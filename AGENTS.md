# AGENTS.md · Rooms 工作台

本地多智能体协作工作台：Node.js（>=24）原生运行 TypeScript，无运行时依赖与打包步骤；前端原生 JS/CSS，Windows 桌面版是 WebView2/Edge 启动器壳。用户文档以中文为准（`README.zh-CN.md`、`docs/guide.zh-CN.md`、`docs/changelog.zh-CN.md`）。

## 运行与测试

- 启动：`node src/server.ts`（固定 `127.0.0.1:43721`；`--no-open` 不打开浏览器并打印地址；`--desktop` 用 Edge 应用窗口；打包版以 `--webview` 启动）。`启动工作台.cmd`/`启动桌面版.cmd` 会补 `ROOMS_CODEX` 与 `.tmp` 临时目录。
- 测试用 Node 内置 runner（仓库无 `node_modules`，无需安装）：全量 `node --test test/*.test.ts`（约 1 分钟）；单文件 `node --test test/flow.test.ts`；过滤 `node --test --test-name-pattern="流程交付隔离会话" test/flow.test.ts`；前端语法 `node --check web\app.js`（改了哪个 `web/*.js` 就检查哪个）。没有 lint/build 步骤；`npm run typecheck` 依赖未附带的 `typescript`，直接跑会失败，以测试 + `node --check` 为准。
- Node 原生类型剥离只支持可擦除语法：不要用 `enum`、`namespace`、构造参数属性；仅类型导入用 `import type`；相对导入保留 `.ts` 后缀。
- 测试临时目录由 `test/temp.ts` 固定到仓库 `.tmp/`；测试用 `Workbench.open(data, workspace, mockExecute)` 注入假执行器，不调用真实 CLI/模型。

## 架构要点

- `src/workbench.ts`：核心协调层；`Workbench.open(data, workspace, execute)` 打开 SQLite（`<data>/workbench.sqlite`，`node:sqlite`）与工作区，`snapshot()` 供前端刷新，`action()` 分发操作，`operations` 跟踪可中止长操作（`generateWorkflow`、`stopCheck` 等）。
- **流程交付会话隔离**：带 `flowId` 的投递每次使用全新会话，不写回 `links.session`、`control_seats`、`control_sessions`、`usage_base`；经典房间与主策空闲聊天仍续接原会话。移除隔离会让每轮重新累积全部流程历史，Token 消耗暴涨；测试在 `test/flow.test.ts`、`test/controls.test.ts`。
- 派发前需求澄清（`src/clarify.ts`）：主策空闲聊天或规划步骤可输出 `ASK` 选择题；用户逐题回答后通过 `clarify` 摘要任务生成 `RESTATE` 复述，**必须由界面 `approveClarification` 确认后才可 `launchFlow` 或恢复规划**。`clarifications` 表保存状态/问题/答案/摘要；`run_pauses` 保存结构化暂停原因。确认前不要创建正式 run 或派工；流程房间测试在 `test/flow.test.ts`。
- 流程状态机：`src/flow.ts` + `src/blueprint.ts` + `src/workflow-ai.ts`，分两层：持久「主骨架」（只依据岗位职责，不读项目文件）和每轮「执行计划」（主策生成 TASK，不写回骨架）。`normalize`/`buildGeneratedFlow` 强制一个规划步骤、实施步骤直接依赖规划、覆盖除主策外全部可分配岗位，并自动追加集成构建/最终复验/最终审查/交付验收。执行岗位 `BLOCKED` 记录为交付并继续；仅主策 `plan` 的 `BLOCKED` 才暂停。改前先读这三文件和 `test/flow.test.ts`、`test/workflow-ai.test.ts`。主策生成主骨架失败会携带错误与原输出自动修正重试一次（`workflowRepairPrompt`，步骤上限 12）；`addStaffingWorkers` 按岗位名复用已有岗位并把 QA/审查官分流到系统步骤；改自动编排必须同步 `src/flow.ts` 的 `ensureStaffingSteps` 与 `web/studio.js` 的 `autoSteps`（`test/workflow-ai.test.ts` 有前后端同构测试）。
- 持续模式：`src/persistent.ts` 提供常量、错误分类、文件指纹与无进展记录；`runs.persistent/persistent_deadline_at` 是启动时固化的策略快照（1000 安全调用、默认 24h/可设 1–48h），`flow.ts` 处理 ASK 自动纠正、审查无限返工与无进展熔断，`workbench.ts` 处理瞬时错误退避恢复、实时截止定时器（覆盖 running、人工 gate 与暂停但仍有在途并行任务）与暂停记录代次校验，并抑制重启后的 `timeout_recovery`；`clear_timeout_recovery` 触发器只在离开 `paused` 时清除标记，手动暂停/停止与终态持久暂停另行显式清除。文件指纹读取失败返回 `null` 不计入无进展，非 Git 项目按实际执行目录校验申报文件为项目内普通文件；工作区容器下的嵌套项目根（含 `.git`/`project.godot`/`package.json` 等标记）由 `src/project-root.ts` 统一解析：`resolveDeclaredFiles` 校验并映射申报文件，`gitProjectRoot` 供 `diff.ts` 基线、`isolation.ts` 隔离和 `workbench.ts` 预检使用，`executionProjectRoot` 供 `controls.ts` 验证命令使用，`mapFilesToRoot` 把工作区路径映射到 Git 基线根；多个 Git/项目根不猜测，无项目标记子目录里的同名文件不算通过；最终验收、中途人工 gate、永久/未知错误和手动暂停不自动继续。改阈值、暂停原因或恢复策略同步 `test/flow.test.ts`。
- `src/cli.ts`：各 CLI Agent（Codex/OpenCode/DeepSeek Harness/Claude Code 等）的探测、模型列表与参数；OpenCode 流在完整 `step_finish`（stop/end_turn）后若因工具目录热更新再开尾随步骤并被中断，`runCli` 在退出码 0 且无真实错误时采用最后一次完整回复，不误报“未收到完整回复”（`Stream.completedText`）；真实错误与从未完整结束仍失败（`test/cli.test.ts`）。新增 runtime 需同步 `src/cli.ts`、`src/flow.ts`、`src/protocol.ts`、`src/types.ts`。`src/adapter.ts`、`src/api*.ts` 负责 API 接入，`src/isolation.ts` 负责 Git 隔离工作树。
- 实时输出：`Stream` 公开字段是最终结果；`live()` 只拼 `activity`/`thinking`/`text` 给预览，不要把思考、工具调用或重试文本并入最终正文。OpenCode 以 `--thinking` 运行并增量解析 `reasoning`/`text`/`tool_use`/`retry`；Codex 的思考与 `command_execution` 也进预览。
- 网络与更新：`src/proxy.ts` 提供 `systemProxy()`/`apiProxyEnv()`（环境变量或 Windows 注册表代理，并给 `NO_PROXY` 补 localhost）。`src/updates.ts` 的 `download()` 检测到系统代理时用 `--use-env-proxy` 启动 `src/update-fetch.ts` 子进程（含重定向白名单与 Range 续传），无代理才直连；不要绕过这套逻辑。
- 交付验收清单：AI 在集成构建/执行步骤用单独的 `DELIVERABLES ["相对路径", ...]` 行申报本轮可直接验收的最终文件（`src/flow.ts` 的 `flowReply` 解析并存入 `flow_results.deliverables`，行从展示正文移除，旧库启动时自动补列；`INTEGRATE_INSTRUCTION` 同时要求程序类任务列出全部平台最终产物、文档整理/调研等无程序产物任务把最终文档整理或打包为 `builds/交付-<主题>.zip` 等归档）。`src/workbench.ts` 的 `deliverables()`/`listDeliverables` 优先读取最新一条申报，校验真实存在、项目内且去重后返回 `{items, source:"ai"}`，任何文件类型均可（zip/docx/pdf/md 等）；无有效申报时回退按 `runs.objective` 关键词扫描，返回 `{items, source:"scan"}`，多平台目标同时列出 EXE/APK，多个变体占满 4 个名额时为每个要求分类保留最佳项。打开旧设计时 `refreshAutoInstructions` 会按历史默认文本精确匹配，把旧版默认集成构建指令升级为带 `DELIVERABLES` 的版本（`LEGACY_INTEGRATE_INSTRUCTIONS` 列出全部已发布历史默认值），不覆盖用户改过或追加的指令；新增指令版本时把上一版加入该集合；`web/studio.js` 按 `source` 显示提示，改提示同步 `web/i18n-studio.js`，改筛选/协议同步 `test/controls.test.ts`、`test/flow.test.ts`、`test/interface.test.ts`。
- `src/server.ts`：静态资源白名单 `assets`（同源 CSP，无外链）+ JSON API + 启动；默认数据目录 `data/`、工作区 `projects/起始空间`。新增 `web/` 文件必须同时加入 `src/server.ts` 的 `assets` 和 `scripts/build-desktop.ps1` 的 `$files` 列表，否则网页或桌面包会 404/缺文件。
- `web/`：无打包，直接由 `server.ts` 提供。`app.js` 主界面与岗位抽屉、运行顶栏/暂停原因卡、需求澄清卡、排队消息条、草稿自动保存与通知；`studio.js` 团队设计器/工作流编辑/交付验收（打开文件夹、三态标记与返工写入）；`org.js` 组织画布；文案在 `web/i18n*.js`，新增文案同时补中英文；聊天 Markdown 统一走 `web/markdown.js`（`window.RoomsMarkdown`），测试在 `test/markdown.test.ts`。`app.js` 已针对长聊天做快照跳过、消息签名重建、Markdown 缓存和输入框 rAF 自适应（最大 180px）；聊天默认只渲染最近 30 条，更早消息折叠为顶部压缩栏，折叠长消息只渲染 1400 字预览；压缩栏可点击「隐藏」并按房间记住（`rooms.chatBannerHidden`），隐藏后由输入框上方的「展开更早的 N 条」入口继续展开并在展开/压缩时恢复压缩栏；`#feed` 禁用原生滚动锚定并用 `feedStartId`/锚点手动保持阅读位置，底部区域变化后显式贴底。改这些路径不要退回全量重绘或重新加 `scrollbar-width: thin`（全局滚动条用 `::-webkit-scrollbar` 细圆角样式，见 `style.css` 末尾）；不要在可滚动容器（`#feed`、`#side` 等）上做整块位移/缩放动画，WebView2 下会导致命中与滚轮异常；不要给滚动容器的侧栏/导航外壳做 margin/translate/opacity 过渡；`#toast` 必须 `pointer-events:none`；运行栏作业条按 `job.id`、附件区按 key 增量更新，静默秒数用 `[data-quiet-since]` 原地更新，不要每秒或每次轮询重建 DOM；指针保护绑定 `pointerId` 并用 `event.buttons & 1` 判断鼠标主键，匹配指针移动刷新 `pointerActiveAt`（看门狗 120 秒）；`feedIntentSeq` 防止过期键盘滚动回调覆盖新状态；拖拽复位用 `dragResetHandlers` 共享注册表并清理已移除表单，不要为每次挂载新增 window 监听；轮询在鼠标/触摸按住期间延后（`pointerHeld`/`refreshPending`）；`guardUi` 只用 `matchMedia` 断点清理失效抽屉/遮罩，不能用空内容或零高度猜测关闭未知 `dialog`；聊天自动贴底用 `feedDetached` 区分用户滚动，不能在用户向上滚动后按 48px 容差抢回底部；改 DOM/ID 前先 grep `web/` 与 `src/`。
- 岗位技能：`src/game-skills.ts` 负责内置技能包（`src/skills.json`）、`taskSkills` 关键词与引擎文件线索（`.gd`/`.tscn`/`.unity`/`.prefab`/`.uproject`）匹配；`src/flow.ts` 的 `normalizeAssignees` 与 `flowPrompt` 把技能写入计划 TASK 并在执行/最终复验提示词的「岗位技能」对象中注入指引，显式 `skills: []` 表示本任务不选。改匹配或注入同步 `test/flow.test.ts`。
- 桌面壳：`scripts/Rooms.cs`、`scripts/Restricted.cs`、`scripts/Setup.cs` 与 `scripts/webview2/` 由 `scripts/build-desktop.ps1` 调用系统 .NET Framework `csc.exe` 编译。WebView2 桌面窗口关闭会平静隐藏到托盘继续运行（不再弹后台提示，托盘菜单退出才停止），仅允许本地 origin 的通知权限；`--desktop` Edge 回退窗口关闭仍停止服务。

## 数据与安全边界

- `data/`、`projects/`、`.tmp/`、`dist/`、`继续开发.md` 已 gitignore。`dist/Rooms/data/workbench.sqlite` 和仓库 `data/` 是用户真实数据；测试/调试用隔离副本，不要直接改动或发布。不要发布带本地访问 token 的启动 URL。
- 界面验证用隔离浏览器或临时副本（优先无头脚本）；不要使用系统级鼠标、键盘或窗口自动化操作真实桌面，也不要停止/重启有任务的 Rooms。`src/flow.ts` 的提示词也禁止执行/验收岗位使用系统级桌面自动化，无法自动化时标「未验证」跳过。

## 打包与发布

- 构建：`powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-desktop.ps1`（需 Windows x64、Node >=24），产出 `dist\Rooms\`、`dist\Rooms-windows-x64.zip`、`dist\Rooms-<ver>-windows-x64.zip`、`dist\Rooms-<ver>-setup-x64.exe`。脚本按 `$files` 白名单复制源码，**新增要发布的 `src/`/`web/` 文件必须加进该列表**。
- 构建前确认没有 Rooms 在运行（`csc.exe` 写 `Rooms.exe` 会失败）。不想停用户实例时，把 `scripts/`、`src/`、`web/`、`package.json`、`LICENSE`、`使用说明.txt` 和 `.tmp/node-v<版本>-LICENSE` 按原相对路径复制到 `.tmp\build-*` 再运行其中的构建脚本，取回产物后删除临时目录。
- 版本号需同步：`package.json`、`web/index.html`、`README.md`、`README.zh-CN.md`、`使用说明.txt`、`docs/changelog.zh-CN.md`、`docs/guide.zh-CN.md`。
- `.github/workflows/rooms-*.yml` 是 0.24–0.26 按版本硬编码的一次性发布 workflow，不是通用 CI；不要只依赖或只改旧 workflow 发布新版本。
- GitHub 直连经常超时：git push 与 API 走 `http://127.0.0.1:7990` 代理（失败重试）；Release 附件上传到 `uploads.github.com`，上传后核对 GitHub asset digest 与本地 SHA-256 一致，临时发布脚本用完删除。git 身份用 `Aknpa-Kacyraho <232061364+Aknpa-Kacyraho@users.noreply.github.com>`。
