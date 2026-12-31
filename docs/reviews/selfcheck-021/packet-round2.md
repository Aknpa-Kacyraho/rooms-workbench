# 第二轮独立评审：Rooms 0.21 自检修复

- 任务 ID：rooms-selfcheck-021
- 目标：确认上一轮 F-001～F-015 的处理，并重新评估当前候选是否仍有阻断问题或重要遗漏。
- CANDIDATE_SHA：`9081487f64848c3a8b7b0eafbb04800b9f1c0c30`（上一轮候选 `8a33e85` → 本轮候选 `9081487`，`git log` 可直接核对）
- BASE_SHA：`b862eaef7248404a768b5d16867dac151efb60bc`
- 上一轮评审对象：`8a33e854a62215a6094a5905d6741a5d907765da`（上轮附件因 PowerShell 重定向为 UTF-16 导致哈希不一致；本轮已改用 `git diff --output=...` 直接输出 UTF-8，附件哈希见下）

## 本轮附件

仅附上一个文件（ChatGPT 文件输入只接受单文件）：

- `rooms-review-021-r2-bundle.txt`（643,927 字节，SHA-256 `6f9c5866e7bdda16f22ef0f027b68b49529db47dd4849db1e5a5bfc30b94b5d9`）
  - 内容 = `git diff --binary --output=... b862eae..9081487` 的完整 UTF-8 diff（与 manifest `diff.sha256` 对应；含全部文档、测试与二进制 WebView2 DLL 差异；630,444 字节，SHA-256 `bdf3926f76ce2e44007b63f70a5ea6a23da6274a713bd8c58e9112fa9b99b591`）+ 分隔标记 + 完整测试日志（128 项，SHA-256 `0d12379712cfdf2613fcfb3fae6543f81072930d5179f85366af99cb03051a71`）。
  - 如果读取附件失败，下面的文字仍包含全部关键改动证据；可只根据文字给出 `INSUFFICIENT_EVIDENCE` 或要求下一轮拆小包，不要猜 `APPROVE`。

## 测试证据

- 命令：`node --test test/api.test.ts test/agents.test.ts test/blueprint.test.ts test/cli.test.ts test/controls.test.ts test/core.test.ts test/desktop.test.ts test/diff.test.ts test/flow.test.ts test/isolation.test.ts test/lean.test.ts test/mcp.test.ts test/restricted.test.ts test/verification.test.ts test/workbench.test.ts`
- 结果：128 tests / 128 pass / 0 fail（测试日志完整附于 bundle 尾部；哈希见上，manifest `review-manifest.json` 同时记录）
- 额外：`node --check` 全部 web/*.js 通过；`scripts/build-desktop.ps1` 重建后 WebView2 独立窗口启动成功、外部直接 `fetch('http://127.0.0.1:43721/')` 返回 403（携带一次性 bootstrap 与 profile 进程链校验）；`csc` 编译 `scripts/Rooms.cs` 通过。
- 测试加载的候选工作树 = `9081487`（仅 `docs/reviews/` 未跟踪，不影响 src/web/scripts/test）。

## 对上一轮 findings 的处理（逐条）

- **F-001（P1，已修复）**：`web/app.js` 移除 `guardUi()` 对业务 `busy` 的任何复位；新增全局操作令牌 `beginOp()`/`endOp()`（`opSeq`/`activeOp`），`act()`、`manageRoom()`、`controls.js` 的 `checkProject()` 均只在持有当前 token 时更新界面、关闭弹窗、弹出错误与释放锁；`finally` 只在 `activeOp === token` 时清理，旧请求不能清除新操作状态；同一时刻仍只允许一个写操作。`checkProject` 的客户端超时改为 30 分钟，`startFlow/confirmFlow` 为 600 秒；`api("state")` 15 秒、`apiFetchModels` 65 秒、其他 120 秒。`send()` 在 busy 时给出 toast。
- **F-002（P1，已修复提示语义并在服务端已有的房间操作互斥基础上说明）**：`api()` 的 Abort 错误改为「等待响应超时，操作可能仍在执行；请先等待片刻并刷新确认状态，再决定是否重试」。服务端 `Workbench.action()` 对 `startFlow/confirmFlow/checkProject/...` 通过 `this.operations` 按房间串行并在完成后由 run 状态/revision 校验拒绝重复启动；`apiSaveProvider/apiDeleteProvider` 超时后用户刷新即可看到是否已生效。未新增跨请求幂等键，属于已知残余（见下）。界面请求超时后不会自动重发，只提示先刷新确认。
- **F-003（P1，已修复）**：`src/api-agent.ts` 的 `insidePath()` 改为对 root→target 每一级组件执行 `lstatSync`：任何 `isSymbolicLink()`（包括 Windows 目录联接）直接拒绝；`lstat` 非 ENOENT 错误一律失败关闭；不再吞掉 `realpathSync` 异常。新增测试 `API 成员文件工具拒绝目录联接、允许 .. 文件名，命令不继承自定义凭据环境变量` 验证目录联接被拒绝且外部文件未创建、`..notes.txt` 可写。
- **F-004（P2，已改进）**：`runCommandTool()` 不再复制全部 `process.env`，改为显式最小白名单（PATH/PATHEXT/SystemRoot/ComSpec/TEMP/TMP/HOME/USERPROFILE/APPDATA/LOCALAPPDATA/ProgramFiles/ProgramData/用户名与常见工具链变量 JAVA_HOME、CARGO_HOME、GOPATH、NODE_PATH、NVM_HOME 等），并强制 `PYTHONIOENCODING=utf-8`；`GH_TOKEN`/`GITHUB_TOKEN`/任意自定义 Token 不继承（测试用假 `GH_TOKEN` 验证输出中为 none 且不含密钥）。文档明确 native 命令仍可读取用户文件，不能当作凭据隔离。
- **F-005（P2，已改进）**：`killTree()` 现在返回是否成功执行终止（Windows 检查 `taskkill /t /f` 的 `status===0` 且无 error；POSIX 检查 `process.kill(-pid)` 结果）；超时结果区分「已超时并请求终止进程树」与「已超时；进程树终止结果未确认」，并最多等待 1.5 秒 child close 再回传。未引入 Job Object。
- **F-006（P2，已改进）**：`postJson()` 对网络错误/超时不再自动重试（抛出说明结果未知的错误）；只有已收到 HTTP 响应的 429/5xx 才重试，优先遵守 `Retry-After`（最大 10 秒）否则 800×n²+抖动退避（最大 5 秒）；`response.text()` 读取异常纳入统一错误分类（返回「读取模型响应中断，结果未知」不自动重试）。未实现供应商幂等键，作为残余风险记录。
- **F-007（P2，已修复）**：工具降级判定收紧为 400/422 且同时满足「tools/function calling」+「not supported/unsupported/不支持」，并排除 tool arguments / tool_call / tool_use / tool_result / tool schema / invalid tool / messages；降级后的最终回复追加明确提示「当前 API 模型不支持工具调用，本次仅返回文本，未实际执行文件修改或命令」，done 事件带 `toolsUnavailable: true`（测试断言该降级提示；未单独为「Invalid tool arguments」误判场景新增测试，规则收紧以静态审查为准）。
- **F-008（P2，已改进）**：`Rooms.cs` 生成 64 位十六进制一次性 `ROOMS_WEBVIEW_BOOTSTRAP` 经环境变量传给 `node src/server.ts --webview`，只有匹配的 bootstrap 才作为 cookie/URL 的 key（不再仅依赖服务端随机值）；`--webview` 模式 GET index 仍要求 `ownsWebviewConnection` 校验：netstat 找到客户端端口所属进程，PowerShell 查进程链，要求 head = msedgewebview2.exe、命令行 `--user-data-dir="?<profile>(?:[\\/"]|$)`（精确正则而非 includes）、祖先进程链包含宿主 pid，失败返回 403（实测外部 fetch 403、窗口正常加载）；该检查只在 index 文档请求执行，不进入高频快照。文档/说明仍明确同用户恶意进程不作为强隔离边界。
- **F-009（P2，已改进）**：`Rooms.cs` 增加 `shuttingDown` 状态、`FormClosing` 置位、`nodeService.Exited` 监听（非主动关闭时弹窗提示「工作台服务已意外停止」并关闭窗口）；启动等待 URL 20 秒、优雅关闭等待 5 秒后强杀；`CleanupOldProfiles` 跳过仍存活的 Rooms PID（并检查进程名）、`host.log` 超 64KB 轮转；profile 退出后延时 700ms 删除，下次启动清理残留。未做渲染进程崩溃/Node 提前退出的自动化故障注入。
- **F-010（P2，已修复）**：`api()` 对成功响应严格 `res.json()`，空正文/HTML/截断 JSON 抛出「工作台返回了无法解析的响应」；非 2xx 才容错读取错误 JSON；返回非对象同样拒绝。
- **F-011（P2，部分处理）**：`trimHistory()` 只按真实用户轮次起点裁剪（OpenAI 的 tool 消息与 Anthropic 的 tool_result user 消息不被当作新轮次），不会拆散工具调用/结果关联；协议切换丢弃历史已有测试（`API 协议切换后自动丢弃不兼容的旧会话历史`）；历史文件 tmp+rename 原子写；Workbench 对同一成员投递队列串行。未新增 500k 边界裁剪的专门测试（列为残余）。
- **F-012（P2，已做低风险优化）**：`src/workbench.ts` 新增 `apiProviders()` 按 `api-providers.json` 的 mtime+size 缓存，保存/删除后清缓存；`apiSaveProvider`/`apiDeleteProvider` 使用缓存并回写 `configureApis`。未将 `configureAgents/configureApis` 全局注册表重构成实例级 RuntimeRegistry，也未拆 catalogRevision/压测 400 模型性能（列为后续架构项）。
- **F-013（P2，已说明/部分处理）**：provider 在子进程启动时通过环境变量快照注入（协议/地址/密钥/模型/stateDir），运行中的 API Agent 使用启动时配置；`apiDeleteProvider` 拒绝仍被活跃成员、designs、team_templates 引用的接入；协议切换会使旧历史自动失效。编辑运行中 provider 的新请求生效、旧请求不受影响；未新增 revision/执行租约级并发测试。
- **F-014（P3，未改）**：外部/自定义 Agent 的 9 种 CLI 适配器仍以 mock 与参数/解析单测为主，未逐一真实 CLI 版本矩阵端到端验证；文档已标注兼容边界（外部/自定义仅 native 权限、MCP 网关仅核心三工具、未检测到时提示安装）。
- **F-015（P2，残余）**：`data/api-providers.json` 仍为本机明文存储（文档已警示），短密钥不做尾号、错误正文对短密钥不回显，已尽量脱敏；未引入 Windows DPAPI，未做自动化密钥泄露扫描。

## 仍然存在的未验证项 / 残余风险（请据此判断）

- 无真实收费模型 API 调用（仅本地 mock 及本机 WebView2 真机窗口/403 验证）。
- WebView2 缺失 Runtime 回退 Edge 路径、WebView2 渲染进程崩溃/Node 提前退出的自动化故障注入未跑；仅正常启动关闭（修复前 4 次 + 本轮重建后 1 次加载截图/403 验证）。
- 前端没有 DOM 自动化测试框架：`beginOp/endOp` 与超时语义仅靠代码审查 + `node --check` + 既有流程手工验证，未运行模拟时钟测试。
- 没有跨请求幂等键；客户端超时后仅改为提示先确认状态。
- 无 `npm run typecheck`（未安装 TypeScript）；未做 400 模型/长时轮询性能基准。
- 未验证 Windows 10、多窗口并发、GPU/DPI 异常等桌面边界。

## 输出要求（严格 JSON，与上轮相同）

只输出一个 JSON 对象（可放 ```json 代码块）。`review_run_id` 必须等于消息顶部脚本附加的 `REVIEW_RUN_ID`；`candidate_sha` 必须是 `9081487f64848c3a8b7b0eafbb04800b9f1c0c30`。`file` 必须是仓库相对路径；每个 finding 至少一条 `evidence` 与可操作的 `required_change`。如仍有 P0/P1 阻断请 `CHANGES_REQUESTED`；没有阻断但仍有非阻断建议时可用 `APPROVE` 并给出 P2/P3。请不要要求修改冻结基准（BASE_SHA）或自动合并发布。

```json
{
  "schema_version": "1.0",
  "review_run_id": "<复制消息顶部 REVIEW_RUN_ID>",
  "candidate_sha": "9081487f64848c3a8b7b0eafbb04800b9f1c0c30",
  "decision": "APPROVE | CHANGES_REQUESTED | REJECT | INSUFFICIENT_EVIDENCE",
  "findings": [
    {
      "id": "F-001",
      "severity": "P0 | P1 | P2 | P3",
      "file": "src/example.ts",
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
