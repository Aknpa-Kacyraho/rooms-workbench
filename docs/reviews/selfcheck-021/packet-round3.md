# 第三轮独立评审：Rooms 0.21.1 桌面生命周期与前端契约修复

- 任务 ID：rooms-selfcheck-021
- 目标：确认第二轮 F-016～F-029 的处理，重点复核三个 P1（WebView2 宿主启动生命周期）及本轮新增的 UI/API 契约修复，给出当前候选是否可以进入发布。
- CANDIDATE_SHA：`fb60a18068cc1b5959d228d7f4e319c40ec60bd3`（HEAD；上一轮 `9081487`）
- BASE_SHA：`b862eaef7248404a768b5d16867dac151efb60bc`
- 附件（单文件）：`rooms-review-021-r3-bundle.txt`（656,676 字节，SHA-256 `ccac1f4827963a9778b8d9d9af2fe5a4db2771c1e221b9b643a9ac227be250b5`）
  - = `git diff --binary --output=... b862eae..fb60a18` 完整 UTF-8 diff（643,192 字节，SHA-256 `3c11038db62b515f088ebdbb74c5ac5cd0356a896a128d52c64ba9097cd1a2b4`，与 manifest `diff.sha256` 对应）+ 完整测试日志（13,433 字节，SHA-256 `54a2be9e6d64841c6544b551537be6dbfd94d0c2abf4d737474ff73a0c60cc99`）。
- 工作树：仅 `docs/reviews/` 评审档案未跟踪，src/web/scripts/test 与 HEAD 一致。

## 测试与真机证据

- `node --test` 全量 15 个测试文件：128 tests / 128 pass / 0 fail（日志附于 bundle 尾部）。
- `node --check` 全部 web/*.js 通过；`csc.exe` 编译新 `scripts/Rooms.cs` 通过（0 error）；`build-desktop.ps1` 重建 0.21.1 分发包通过。
- 真机启动验证（Windows 11，WebView2 Runtime 159）：重建后的 `Rooms.exe` 异步启动窗口成功，`host.log` 无初始化/加载失败记录；PrintWindow 截图确认工作台页面完整渲染；同时从 Node 进程直接 `fetch('http://127.0.0.1:43721/')` 得到 403「无法验证独立窗口」，说明 WebView2 连接归属校验生效且正常窗口可通过。
- 桌面初始化/导航失败注入、WebView2 主进程/渲染进程崩溃、Node 提前退出、端口占用、缺失 WebView2 Runtime 回退 Edge 仍未做自动化故障注入（见残余）。

## 对第二轮 findings 的处理

### P1（已修复）

- **F-016（WebView2 初始化阻塞 STA）**：完全移除 `CoreWebView2Environment.CreateAsync(...).GetAwaiter().GetResult()` 同步等待。`RunWebView2` 先创建 Form + WebView2 控件并进入 `Application.Run(form)`；在 `Form.Shown` 的 async 事件处理中 `await CoreWebView2Environment.CreateAsync(null, userData)`，再 `await view.EnsureCoreWebView2Async(environment)`，最后 `core.Navigate(url)`。每次异步阶段用 `Task.WhenAny(..., Task.Delay(30000))` 限时；另启动 30 秒 WinForms `Timer` watchdog 覆盖整个初始化+导航+页面就绪阶段；任一失败或超时设置 `initFailedFromWebview` 并关闭窗口，最终清理 Node 服务并回退 Edge（返回码 2）。
- **F-017（导航误当就绪）**：引入页面就绪握手。`web/app.js` 在首次成功请求 `state` 并 `render()` 后调用 `window.chrome?.webview?.postMessage("rooms-ready")`（只发一次，普通浏览器无此 API 时为 no-op）；`Rooms.cs` 的 `WebMessageReceived` 只在消息为 `rooms-ready` 且 `e.Source` 以 `http://127.0.0.1:` 开头时才置 `ready = true` 并停止 watchdog；仅调用 `core.Navigate(url)` 不置 ready。首次 `NavigationCompleted` 失败（`ready == false && !e.IsSuccess`）立即记录 `initError`、关闭并回退。因此 HTTP 403/页面 JS 失败/403 API 不会误判就绪（30 秒 watchdog 会兜底回退）。
- **F-018（Node 退出监听竞态）**：`StartService` 在 `process.Start()` 之前订阅 `Exited`（`EnableRaisingEvents = true` 已在订阅前设置），回调只把退出事实写入锁保护的 `nodeExited/nodeExitCode` 状态，然后若 `activeForm` 已存在且有窗口句柄才 `BeginInvoke(ShowNodeExitNotice)`；`Form.Shown` 开始时再次读取 `nodeExited`，若已退出直接 `ShowNodeExitNotice()`。`ShowNodeExitNotice` 幂等、设置 `nodeExitNoticeShown`，弹窗提示「工作台服务已意外停止…请查看 .tmp\host.log 后重新打开 Rooms」并关闭窗口。主动停止前设 `suppressNodeExit = true`，避免用户关闭窗口时误报。

### P2/P3（已处理 / 部分处理 / 残余）

- **F-019（ProcessFailed 分类）**：`BrowserProcessExited` 不再尝试 `core.Reload()`，直接提示「界面内核进程已退出…请重新打开 Rooms」并关闭表单；其他渲染/GPU/工具子进程失败最多自动 `core.Reload()` 3 次，超过后提示并关闭。未实现重建 WebView2 控件/控制器。
- **F-020（退出码契约）**：`RunWebView2` 改为返回 0=正常关闭、1=启动失败（已弹窗，不再回退）、2=WebView2 初始化/加载失败（可回退）；`Main` 按返回值 `return 0/1` 或进入 `RunLegacy`。Node URL 等待超时/无效 URL/异常分支统一调用 `StopService()` 后 `Fail()` 并返回 1；`StopService()` 在强制 Kill 后会再 `WaitForExit(1500)`。
- **F-021（历史超限）**：新增 `HISTORY_LIMIT = 500000` 与 `historySize()`；每轮模型调用前和最终保存前检查 `JSON.stringify(history).length`，超过即抛出「对话历史超过 500000 字符上限，请拆分任务或新开会话后重试」，不再静默保存超限历史；原有按完整用户轮次裁剪保留。未做单轮摘要压缩与自动化 500k 边界测试（残余）。
- **F-022（工作台二次重试）**：`Workbench.process()` 的重试条件改为 `retryableFailure(err) && !String(runtime).startsWith("api-")`——API 成员整轮不再自动重放（代理内只对已收到 HTTP 响应的 429/5xx 做最多 3 次带 `Retry-After` 的请求级重试；网络/超时不自动重发；不重放已执行工具）。CLI 适配器保持原退避重试。
- **F-023（insidePath 根/基准）**：保留逐组件 `lstatSync` 失败关闭/拒绝符号链接与目录联接；根目录沿用 Workbench 已 `realpathSync` 的 cwd（resolve(cwd)）；文档明确该限制是文件工具约束而非系统沙箱，不防御同用户并发路径替换（残余）。未额外做根目录联接测试。
- **F-024（弹窗归属与 AbortError）**：`modal()` 维护递增 `dialogRevision`；`act()`/`manageRoom()` 开始时捕获 `originDialog`，仅在 `dialogRevision === originDialog` 时自动 `close()` 当前弹窗，不误关用户后来打开的新弹窗。`api()` 的 `res.json()` 内层 catch 遇到 `AbortError` 或 `ctrl.signal.aborted` 时重新抛出，由外层统一转成超时提示。无前端模拟时钟/DOM 自动化测试（残余）。
- **F-025（响应结构验证）**：新增 `isSnapshot()`（校验对象且非数组、`rooms`/`tools` 数组、`detail.room.id` 字符串、`detail.members` 数组）；`state` 响应必须是合法快照，`apiFetchModels` 必须含 `models` 数组，任何包含 `rooms/tools/detail` 的响应也必须是合法快照，否则抛错且不关闭弹窗/render 旧数据。未覆盖所有非快照操作字段（残余）。
- **F-026（profile 精确匹配）**：`ownsWebviewConnection` 现在先检查 `parentPid` 为正整数且有效；`netstat` 包在 try/catch 中失败拒绝；从命令行解析 `--user-data-dir=(?:"([^"]+)"|(\S+))` 的实际值，规范化小写并去尾斜杠后与期望 profile 精确比较（允许 WebView2 实际使用的 `profile\EBWebView` 子目录），不再用前缀/包含匹配；仍要求 `head.name === msedgewebview2.exe` 且进程链包含宿主 PID。
- **F-027（文档同步）**：更新 `docs/changelog.zh-CN.md`（新增 0.21.1 条目并修正 0.21.0/0.20.0 中过时描述）与 `docs/guide.zh-CN.md`：移除「busy 150 秒自动复位」，说明操作令牌与不同超时（state 15 秒、apiFetchModels 65 秒、checkProject 30 分钟、startFlow/confirmFlow 600 秒、其他 120 秒）；明确超时不代表取消、网络/超时未知结果不自动重试、429/5xx 的 Retry-After 重试、API 成员整轮不重放；用量为非流式汇总而非流式；文件工具拒绝符号链接/目录联接、命令最小环境白名单及 native 边界。
- **F-028（配置缓存/注册表）**：保留 `apiCache`（mtime+size）；未做实例级 RuntimeRegistry/400 模型基准/条件快照（列为后续架构项）。
- **F-029（凭据扫描）**：仍为本机明文 `api-providers.json`；已有短密钥不显示尾号、错误正文短密钥不回显的测试与实现；未引入 DPAPI 或统一自动化泄露扫描（列为后续）。

## 仍然存在的未验证项 / 残余（请据此判断）

- 无真实收费模型 API 调用；全部 API 协议用本地 mock 验证。
- WebView2 的故障注入（env 永不完成/延迟完成、首次导航失败、HTTP 403 页面、Node 提前退出、端口冲突、主/渲染进程崩溃、缺失 Runtime 回退 Edge）未自动化执行；仅做正常启动+页面握手成功+外部 fetch 403 真机验证与代码审查。
- 前端无 DOM/模拟时钟自动化测试；操作令牌/弹窗版本/超时语义依赖代码审查和 `node --check`。
- 未安装 TypeScript，无 `npm run typecheck`。
- 无跨请求幂等键；超时后只提示先刷新确认状态。
- 历史单轮超限只终止并提示，不做摘要压缩。
- 运行时注册表仍为模块级状态；未做 400 模型压力基准。
- 外部/自定义 Agent CLI 版本矩阵、Windows 10、多显示器 DPI、缺失 WebView2 等未验证。

## 输出要求（严格 JSON）

只输出一个 JSON 对象（可放 ```json 代码块）。`review_run_id` 必须等于消息顶部脚本附加的 `REVIEW_RUN_ID`；`candidate_sha` 必须为 `fb60a18068cc1b5959d228d7f4e319c40ec60bd3`；`file` 用仓库相对路径；每个 finding 至少一条 `evidence` 和可操作 `required_change`。若仍有 P0/P1 阻断请 `CHANGES_REQUESTED`；没有阻断但仍有非阻断优化建议时可用 `APPROVE` 并列为 P2/P3。不要要求修改冻结基准或自动合并发布。

```json
{
  "schema_version": "1.0",
  "review_run_id": "<复制消息顶部 REVIEW_RUN_ID>",
  "candidate_sha": "fb60a18068cc1b5959d228d7f4e319c40ec60bd3",
  "decision": "APPROVE | CHANGES_REQUESTED | REJECT | INSUFFICIENT_EVIDENCE",
  "findings": [
    {
      "id": "F-001",
      "severity": "P0 | P1 | P2 | P3",
      "file": "scripts/Rooms.cs",
      "location": "line or symbol",
      "description": "具体问题",
      "evidence": ["可核验的代码/日志/测试证据"],
      "required_change": "具体修复要求或优化建议",
      "category": "correctness | security | architecture | compatibility | test_gap | other",
      "confidence": "high | medium | low",
      "blocking": false
    }
  ],
  "test_assessment": { "passed": [], "failed": [], "not_run": [], "insufficient_evidence": [] },
  "architecture_assessment": {
    "contract_consistency": "pass | concern | fail",
    "lifecycle_correctness": "pass | concern | fail",
    "compatibility": "pass | concern | fail",
    "regression_risk": "low | medium | high"
  },
  "final_rationale": "一句话结论"
}
```
