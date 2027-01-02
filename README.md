# Rooms · A local workbench for AI coding teams

**English** · [简体中文](README.zh-CN.md)　|　把 Codex、OpenCode、DeepSeek Harness 以及 Claude Code、Gemini CLI、Qwen Code、Copilot CLI、Cursor CLI、Goose 等主流 Agent 放进同一个房间，分工、并行执行，最后由你验收。

Ask **Codex** to plan a feature, **OpenCode** to build the UI, and **DeepSeek Harness** to write the tests. Follow their work in one room, inspect the changes, and send a single task back for revision. You can also start with just one CLI.

**[Windows x64 installer](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/download/v0.30.15/Rooms-0.30.15-setup-x64.exe)** · **[Download for Windows x64 (ZIP)](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/latest)** · [Direct download · v0.30.15](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/download/v0.30.15/Rooms-0.30.15-windows-x64.zip) · [Quick start](#quick-start) · [Run from source](#run-from-source)

[![Rooms showing a planner assigning search and testing tasks to two agents, with the results awaiting review](docs/images/workbench-en.png)](docs/images/workbench-en.png)

*Example project with simulated agent replies. Rooms follows your Windows display language or browser language by default. Choose **Settings → Language** to switch between English, Simplified Chinese and the system default. The selection is saved locally.*

## Quick start

1. **Prepare one tool, or connect an API directly.** Install and sign in to any supported CLI — Codex, OpenCode, DeepSeek Harness, Claude Code, Gemini CLI, Qwen Code, GitHub Copilot CLI, Cursor CLI or Goose — and check that it works in a terminal. Or skip CLIs entirely: open **Settings → API providers**, enter an API endpoint and key, fetch the model list and pick a model. The Windows package includes Node.js and opens its own desktop window via the built-in WebView2 Runtime (included with Windows 11; falls back to Microsoft Edge if WebView2 is unavailable).
2. **Open Rooms.** Extract the entire ZIP to a writable folder and run `Rooms/Rooms.exe`. Check **Settings → Tools & connections** in the lower left. Installed CLIs are detected automatically after a refresh; other CLIs can be added with a JSON manifest in `data/agents/` (protocol in the Chinese guide).
3. **Create your team.** In **协作大厅** (Lobby), choose **快速开始** (Quick start). Pick a trusted project folder. Assign a planner and a worker, then select **创建团队** (Create team). Both roles can use the same CLI in separate sessions. Creating the team makes no model calls.
4. **Run a small task.** Review permissions and limits in **运行设置** (Run settings). Choose **启动流程** (Start workflow), enter a goal like the one below, check the estimated calls, then select **开始执行** (Start run).
5. **Review the result.** Open **查看交付** (View delivery). Check the files and test evidence, then choose **确认验收** (Accept) or **退回** (Request changes) and select the step to redo.

> **Try this in an empty folder**
>
> Create a self-contained bookmark page in index.html with three sample links and case-insensitive search. Clearing the search should restore all links. Use no dependencies. Only change index.html and report how you tested it.

## How teams work

| Design a team | Set the workflow |
| --- | --- |
| [![Team designer with a manager and eight roles](团队设计器.png)](团队设计器.png) | [![Planning, parallel work and human review steps](工作流程.png)](工作流程.png) |
| Drag roles into place, assign tools and models, and save the setup as a template. | Run independent steps in parallel. Add dependencies or pause for a human decision. |

- **Separate sessions.** Each role can keep its own conversation across runs. [See session and model settings](会话与模型.png).
- **Review before applying changes.** Enable Git isolation on a clean repository with at least one commit to give each session a worktree. Preview the merge and run a trusted check before applying it. By default, agents share the project folder and can edit it immediately. Rejecting a result does not undo edits.
- **Control retries and cost.** Check planned calls, set concurrency and call limits, and retry unfinished work. Token and cost estimates depend on what each tool reports.
- **Use external MCP on demand.** Sessions load only a lightweight gateway. When an agent needs GitHub, browser, Blender, COMSOL or Godot tools, it discovers and starts that MCP server itself instead of preloading everything or asking you to enable it manually.

## Run from source

With Node.js 24 or later, run this command from the repository root. No runtime dependencies need to be installed.

```sh
node src/server.ts
```

Keep the terminal open. Press Ctrl+C to stop the server. On Windows, you can also use `启动桌面版.cmd` for the desktop window.

**Data and upgrades.** Rooms stores collaboration data locally. Your CLIs may send prompts and project content to providers and incur charges. Use trusted projects only. Close Rooms and back up `data/` and `projects/` before upgrading. Closing the desktop window minimizes Rooms to the system tray and keeps active jobs running; choose Exit from the tray menu to stop them.

[Releases](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases) · [Full manual in Chinese](docs/guide.zh-CN.md) · [MIT license](LICENSE)

Rooms is a standalone workbench based on [opencode-rooms](https://github.com/Aknpa-Kacyraho/opencode-rooms) 0.3.7. The two applications use separate databases.
