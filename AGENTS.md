# AGENTS.md · Rooms 工作台

本地多智能体协作工作台：Node.js 原生执行 TypeScript（无运行时依赖、无打包步骤），前端为原生 JS/CSS，Windows 桌面版是 WebView2/Edge 启动器壳。面向用户文档以中文为准（`README.zh-CN.md`、`docs/guide.zh-CN.md`、`docs/changelog.zh-CN.md`）。

## 运行与测试

- 启动网页版：`node src/server.ts`（固定 `127.0.0.1:43721`；`--no-open` 只打印地址；`--desktop` 用 Edge 应用窗口；打包后的 exe 以 `--webview` 启动）。`启动工作台.cmd` / `启动桌面版.cmd` 会补 `ROOMS_CODEX` 与 `.tmp` 临时目录。
- 测试用 Node 内置 runner（仓库无 `node_modules`，无需安装）：
  - 全量：`node --test test/*.test.ts`（16 个文件，约 50 秒）
  - 单文件：`node --test test/flow.test.ts`
  - 过滤用例：`node --test --test-name-pattern="BLOCKED" test/flow.test.ts`
  - 前端语法：`node --check web\app.js`（没有 lint/build 步骤）
- `npm run typecheck` 依赖 devDependencies 里的 `typescript`，仓库不附带 `node_modules`，直接运行会失败；以测试 + `node --check` 为准。
- Node 原生类型剥离只支持可擦除语法：不要用 `enum`、`namespace`、构造参数属性；仅类型导入用 `import type`；相对导入保留 `.ts` 后缀。
- 测试临时目录由 `test/temp.ts` 固定到仓库 `.tmp/`；测试通过 `Workbench.open(data, workspace, mockExecute)` 注入假执行器，不需要真实 CLI/模型。`flow.test.ts` 较慢（约 40 秒）。

## 架构要点

- `src/workbench.ts`：核心协调层。`Workbench.open(data, workspace, execute)` 打开 SQLite（`<data>/workbench.sqlite`，`node:sqlite`）和工作区；`snapshot()` 供前端刷新，`action()` 分发所有操作；`operations` 跟踪可中止的长操作（如 `generateWorkflow`、`stopCheck`）。
- `src/server.ts`：静态资源白名单 `assets` + JSON API + 启动；默认数据目录 `data/`、工作区 `projects/起始空间`。**新增 `web/` 文件必须同时加入 `src/server.ts` 的 `assets` 映射和 `scripts/build-desktop.ps1` 的 `$files` 列表**，否则网页或桌面包会 404/缺文件。
- `src/flow.ts` + `src/blueprint.ts` + `src/workflow-ai.ts`：流程状态机与蓝图规范化。流程分两层：持久「主骨架」（`generateWorkflow`/`buildGeneratedFlow`，只依据岗位职责，不读项目文件）和每轮「执行计划」（主骨架的 `plan` 步骤由主策生成 TASK，不写回骨架）。`normalize`/`buildGeneratedFlow` 强制约束：仅一个规划步骤、实施步骤必须直接依赖规划步骤、覆盖除主策外全部可分配岗位、自动追加系统步骤（集成构建/最终复验/最终审查/交付验收）。执行岗位输出 `BLOCKED` 会记录为交付并继续；只有主策 `plan` 步骤 `BLOCKED` 才暂停。改这些逻辑先读三个文件和 `test/flow.test.ts`、`test/workflow-ai.test.ts`。
- `src/cli.ts`：各 CLI Agent（Codex/OpenCode/DeepSeek Harness/Claude Code 等）的探测、模型列表、参数与权限/MCP 参数；新增 runtime 需同步 `src/cli.ts`、`src/flow.ts` 的岗位分配/权限与 `src/protocol.ts`、`src/types.ts`。`src/adapter.ts`、`src/api*.ts` 负责 API 接入；`src/isolation.ts` 负责 Git 隔离工作树与快照合并。
- `web/`：无打包，直接由 `server.ts` 提供。`app.js` 主界面与岗位抽屉、`studio.js` 团队设计器/工作流编辑、`org.js` 组织画布；界面文案在 `web/i18n*.js`，新增文案要同时补中英文。改 DOM/ID 前先 grep `web/` 与 `src/`。
- `scripts/Rooms.cs`、`scripts/Restricted.cs`、`scripts/webview2/`：Windows 桌面壳与权限助手，由 `scripts/build-desktop.ps1` 调用系统 .NET Framework `csc.exe` 编译。

## 数据与安全边界

- `data/`、`projects/`、`.tmp/`、`dist/`、`继续开发.md` 已 gitignore。`dist/Rooms/data/workbench.sqlite`、仓库 `data/` 是用户真实数据；测试与调试用隔离副本，不要直接改动或发布。不要发布带本地访问 token 的启动 URL。
- 验证界面用隔离浏览器或临时副本；不要使用系统级鼠标/窗口自动化，也不要重启/停止用户正在运行且可能有任务的 Rooms（会中断任务）。

## 打包与发布

- 构建桌面包：`powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-desktop.ps1`，产出 `dist\Rooms\` 与 `dist\Rooms-windows-x64.zip`。脚本从 `$files` 白名单复制源码，**新增要发布到桌面包的 `src/`/`web/` 文件必须加进该列表**。
- 构建前必须确认没有 Rooms 在运行（`Rooms.exe` 被占用时 `csc.exe` 编译失败）；不想停掉用户实例时，把源码复制到 `.tmp\build-*` 隔离副本再构建。
- 版本号需同步：`package.json`、`web/index.html`、`README.md`、`README.zh-CN.md`（下载链接）、`使用说明.txt`、`docs/changelog.zh-CN.md`、`docs/guide.zh-CN.md`；发布包为 `dist\Rooms-<ver>-windows-x64.zip`。
- GitHub 直连经常超时：git push 与 API 走 `http://127.0.0.1:7990` 代理（失败重试）；Release 附件上传 `uploads.github.com`，上传后核对 GitHub asset digest 与本地 SHA-256 一致，临时发布脚本用完删除。git 提交身份用 `Aknpa-Kacyraho <232061364+Aknpa-Kacyraho@users.noreply.github.com>`。
