# 独立架构与质量评审：Rooms 0.21 自检优化候选

- 任务 ID：rooms-selfcheck-021
- 评审对象：本地多智能体协作工作台 Rooms（仓库 `D:\Works\Rcodex\Rooms`，Node 26 原生运行 TypeScript，无第三方运行时依赖；Windows 桌面壳为 C# WinForms + 内嵌 WebView2）
- 目标（一句话）：在保留 0.20 新增的「API 直接接入」与 9 种 Agent CLI/自定义接入的基础上，确认 0.21 的独立 WebView2 桌面窗口、界面无响应防护与自检加固没有正确性、安全、生命周期或回归问题，并给出优先级明确的优化建议。
- CANDIDATE_SHA：`8a33e854a62215a6094a5905d6741a5d907765da`（自检加固提交；整体候选 = 该提交相对 0.18.2 的全部变更）
- BASE_SHA：`b862eaef7248404a768b5d16867dac151efb60bc`（Rooms 0.18.2）
- DIFF_SHA256：`4d84e0e92269759c3b63a8d7b2f8e27dba2a4fdcaad1194ecbc2a6f1a0e6adb9`（base..candidate 全部 diff 哈希）
- TEST_EVIDENCE_SHA256：`fdb7ea68ad68fbe4b64cb7d5de0857d7c3e2a252b0268071902715e4b94547cc`

## 附件（如随本条消息附上）

- `rooms-review-021-source.diff`：src/web/scripts/test 的完整 unified diff（约 409 KB）
- `rooms-review-021-api.ts`：API 接入配置、模型拉取、密钥脱敏
- `rooms-review-021-api-agent.ts`：内置 API 编程代理（OpenAI 兼容 / Anthropic Messages 工具循环）
- `rooms-review-021-Rooms.cs`：WebView2 独立窗口宿主
- `rooms-review-021-test.log`：127 项自动化测试日志（Node 26，全部通过）
- 未上传的源码（在仓库中可查）：`src/cli.ts`（Agent 适配器注册表/Stream/runCli/API 运行时配置）、`src/workbench.ts`（API 管理动作、工具快照、重试）、`src/server.ts`（webview/desktop 鉴权）、`src/desktop.ts`（窗口连接归属校验）、`web/app.js`（界面守护、超时、API 设置）、`web/controls.js`、`web/team.js`。

## 背景与改动概览（0.18.2 → 候选）

1. **主流 Agent CLI 预留适配（0.19.0）**：`src/cli.ts` 除 OpenCode/Codex/DeepSeek Harness 外，内置 claude-code、gemini-cli、qwen-code、copilot-cli、cursor-cli、goose 的检测/参数/输出解析；`data/agents/*.json` 自定义清单（参数模板 placeholders、env、JSONL/text 输出、热加载）；运行时列表动态并入 `src/workbench.ts`、`src/blueprint.ts`、`src/flow.ts`。
2. **API 直接接入（0.20.0）**：`src/api.ts` 保存供应商（`data/api-providers.json`，密钥不回显仅尾号/已保存）、调用 `/models` 拉取模型（`src/api-fetch.ts` 辅助进程，支持 Anthropic 分页）；`src/workbench.ts` 新动作 `apiFetchModels/apiSaveProvider/apiDeleteProvider`，占用检查（活跃成员、designs、team_templates）；`src/cli.ts` 把 `api-<id>` 作为运行时，`runCli` 经子进程 `src/api-agent.ts` 执行；内置代理实现 OpenAI 兼容 Chat Completions（含 DeepSeek `reasoning_content` 回传）与 Anthropic Messages（tool_use/tool_result）两种协议的工具循环，提供 read_file/write_file/edit_file/list_files/run_command 五个工具，路径限制在 cwd 且检查 symlink；命令子进程剔除 `ROOMS_*` 及常见 `*_API_KEY`；会话历史保存 `data/api-sessions/<id>.json`（500k 截断、协议变更自动丢弃旧历史）；briefOnly 无工具且不写历史；模型不支持工具时 400/422 降级纯文本；用量归一为 Rooms 口径（input 含缓存、output 含推理）。
3. **独立 WebView2 桌面窗口（0.21.0）**：`scripts/Rooms.cs` 由原 Edge `--app` 启动器改为 WinForms + WebView2 宿主，WebView2 SDK 程序集与 `WebView2Loader.dll` 嵌入 Rooms.exe；启动 `node src/server.ts --webview`，读取 stdout 的 URL 后导航；渲染进程异常自动 reload；关闭窗口关闭 stdin 让 node 优雅 stop，并删除 `.tmp/webview-<pid>`；缺失 WebView2 回退旧 Edge `--desktop` 流程。`src/server.ts` 新增 `--webview` 鉴权模式（index 下发 HttpOnly cookie，后续 /api 与上传要求 cookie + Origin）。
4. **界面无响应防护**：`web/app.js` 的 `api()` 按操作设置 Abort 超时（state 15s、apiFetchModels 65s、checkProject 无超时依赖界面守护、startFlow/confirmFlow 600s、其他 120s）；`act/manageRoom/checkProject` 维护 `busy`+`busyAt`，处理中再点有 toast 提示；`guardUi()` 每 1.2s 修正残留遮罩、关闭空模态框、150s 复位 busy；Escape 复位侧栏；移除原生 confirm，改为二次点击确认；上传加 120s 超时。
5. **自检加固（8a33e85）**：`src/desktop.ts` 新增 `ownsWebviewConnection()`：在 --webview 模式下，GET index 时用 netstat 找 TCP 连接所属进程，再用 PowerShell 查进程链，要求连接所属进程是 msedgewebview2.exe、命令行包含本次 `--user-data-dir`（`ROOMS_WEBVIEW_PROFILE` 由宿主传入）且祖先进程链包含宿主 pid（`ROOMS_WEBVIEW_PARENT_PID`），否则 403——防止本机其他进程直接 GET localhost:43721 领取 cookie；`Rooms.cs` 清理旧 profile 时跳过仍存活的 Rooms 进程、host.log 超 64KB 轮转；`api-agent.ts` 子命令输出流使用 `setEncoding('utf8')` 避免跨 chunk 多字节截断。

## 约束与已知边界

- 不修改冻结基准（BASE_SHA）；本评审不要求自动合并或发布。
- 仅本机、无第三方 npm 运行时依赖；TypeScript 由 Node 26 类型剥离执行，未安装 tsc，无法运行 `npm run typecheck`。
- 桌面仅 Windows x64；WebView2 运行时依赖系统自带版本（Win11 内置），缺失时回退 Edge，此回退路径未真机删除运行时验证。
- API 密钥明文保存在本机 `data/api-providers.json`（文档已警示），页面快照只返回尾号/已保存；API 成员固定 native 权限，不支持受限沙箱；自定义/外部 Agent 也只支持 native。
- 未对真实收费模型 API 发起调用（全部用本地 mock HTTP 服务验证协议格式）；真机只验证了 WebView2 窗口渲染、关闭清理与外部直接请求返回 403。
- 已修复上一轮独立审查发现的 15 项问题（Copilot stdin/plan、.bat、协议切换历史、密钥短串、5xx 重试、stdin EPIPE、进程树终止、原型键、MCP 提示注入范围等），见 `docs/changelog.zh-CN.md` 0.20.0/0.21.0。

## 测试证据

- 命令：`node --test test/api.test.ts test/agents.test.ts test/blueprint.test.ts test/cli.test.ts test/controls.test.ts test/core.test.ts test/desktop.test.ts test/diff.test.ts test/flow.test.ts test/isolation.test.ts test/lean.test.ts test/mcp.test.ts test/restricted.test.ts test/verification.test.ts test/workbench.test.ts`
- 结果：127 tests / 127 pass / 0 fail（日志即附件 `rooms-review-021-test.log`；哈希见上）
- 额外验证：`node --test test/api.test.ts test/desktop.test.ts` 7 pass；`web/app.js`、`web/controls.js` 等 `node --check` 通过；`scripts/build-desktop.ps1` 构建 0.21.0 ZIP；本机连续 4 次启动/关闭 WebView2 窗口退出码 0、无残留 node、profile 目录已清理；`node -e fetch('http://127.0.0.1:43721/')` 在 webview 模式返回 403；PrintWindow 截图确认独立窗口正常渲染工作台。
- 测试加载的候选：工作树 HEAD=8a33e85（未提交评审文档；8a33e85 之后未改动 src/web/scripts）。

## 未验证项

- 无真实 OpenAI/DeepSeek/Anthropic/Gemini API 端到端（仅 mock 协议测试）；第三方 OpenAI 兼容网关对 `tool_choice`、`reasoning_content`、流式/非流式差异未逐一实测。
- 回退 Edge `--desktop` 路径未在缺少 WebView2 Runtime 的机器上验证。
- 仅在 Windows 11 本机验证，未测 Windows 10、无 WebView2、多显示器 DPI、长时多窗口并发。
- `api()` 超时与 `guardUi` 仅代码/静态检查与早期浏览器手工流程验证，未做自动化前端 DOM 测试；WebView2 非预期崩溃自动 reload 未做故障注入。
- 受限权限、Git 隔离、最终审查官与 API/外部 Agent 的真实组合未端到端运行（既有流程测试主要使用 mock execute）。
- 单实例/快速双击启动时 `CleanupOldProfiles` 与新实例的竞态仅代码推断（已按 PID 存活跳过）。

## 请重点评估（也欢迎指出本清单之外的实质问题）

1. **正确性/生命周期**：WebView2 宿主启动/退出、stdin 优雅关闭、node 提前退出、profile 清理；`server.ts --webview` 鉴权与 cookie/Origin 校验是否存在绕过或误拒；`ownsWebviewConnection` 的进程链/命令匹配是否可靠。
2. **安全/权限**：API 密钥在快照/错误/子进程环境/日志中的泄露面；API agent 文件工具与 symlink 检查；`run_command` 的环境剥离、进程树终止；自定义 Agent 清单/外部适配器参数注入与 `ROOMS_*` 覆盖。
3. **API 协议与状态一致性**：OpenAI/Anthropic 工具循环、历史截断与协议切换、DeepSeek 推理字段、usage 归一、错误映射与重试（429/5xx/超时）、`apiSaveProvider` 删除占用检查。
4. **前端健壮性**：超时/guardUi 是否可能误关用户弹窗、误复位 busy 导致并发操作、或仍存在“所有界面点不动”的路径；模型选择、API 设置表单边界。
5. **架构/可维护性/性能**：`cli.ts` 体量、运行时注册表全局状态（configureAgents/configureApis）多实例测试与生产影响、每 1.8s snapshot 中重复 loadApiProviders 与 detect、工具列表带 400 模型时的 JSON 体积与渲染性能。
6. **测试缺口**：最值得补的 3–5 个测试或验证命令。

## 输出要求（严格 JSON）

只输出一个 JSON 对象（可放在 ```json 代码块内），不要输出 JSON 之外的结论。`review_run_id` 必须原样等于本条消息最顶部脚本加上的 `REVIEW_RUN_ID` 值；`candidate_sha` 必须是 `8a33e854a62215a6094a5905d6741a5d907765da`。`file` 必须是相对仓库的路径，`evidence` 至少一条，`required_change` 具体可操作。若认为存在 P0/P1 阻断问题请用 `CHANGES_REQUESTED`；没有阻断问题但仍有非阻断优化建议时可 `APPROVE` 并把建议列为 P2/P3。

```json
{
  "schema_version": "1.0",
  "review_run_id": "<复制消息顶部 REVIEW_RUN_ID>",
  "candidate_sha": "8a33e854a62215a6094a5905d6741a5d907765da",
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
