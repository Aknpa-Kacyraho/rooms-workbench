# Rooms · 本地 AI 编程协作工作台

[English](README.md) · **简体中文**

让 **Codex** 负责规划，**OpenCode** 开发界面，**DeepSeek Harness** 编写测试；也可以换用 **Claude Code**、**Gemini CLI**、**Qwen Code**、**GitHub Copilot CLI**、**Cursor CLI**、**Goose**，或通过 `data/agents/` 清单接入其他命令行 Agent。你可以在一个房间里看分工、查改动、验收结果，也可以只退回需要修改的任务。只装了一种工具，也能用两个独立会话开始协作。

**[Windows x64 安装版](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/download/v0.30.14/Rooms-0.30.14-setup-x64.exe)** · **[下载最新版 · Windows x64 免安装包](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/latest)** · [直接下载 v0.30.14 ZIP](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases/download/v0.30.14/Rooms-0.30.14-windows-x64.zip) · [快速开始](#快速开始) · [使用手册](docs/guide.zh-CN.md)

[![书签管理器示例，主策分工，前端和测试并行交付，等待人工验收](docs/images/workbench.png)](docs/images/workbench.png)

*工作台实机截图。示例项目使用模拟会话回复，点击图片可查看大图。*

桌面版默认跟随 Windows 显示语言，网页版跟随浏览器首选语言。左下角「设置 / Settings → 界面语言」可选跟随系统、简体中文或 English，选择会保存在本机。

## 快速开始

1. **准备一个工具，或直接接入 API。** 可以任选 Codex、OpenCode、DeepSeek Harness、Claude Code、Gemini CLI、Qwen Code、GitHub Copilot CLI、Cursor CLI 或 Goose，安装并登录后确认能在终端正常使用；也可以不装任何 CLI，在「设置 → API 接入」填写服务地址和 API Key，从 API 获取模型列表后直接选择模型。Windows 免安装包内置 Node.js，直接打开独立桌面窗口（使用系统 WebView2 运行时，Windows 11 已内置；缺失时自动回退到 Microsoft Edge）。
2. **打开工作台。** 完整解压 ZIP 到可写目录，双击 `Rooms/Rooms.exe`。点左下角「设置 / Settings」里的「工具与连接」检查识别结果。刚装好的 CLI 刷新工作台后会自动出现；其他命令行 Agent 可按[使用手册](docs/guide.zh-CN.md) 在 `data/agents/` 放入 JSON 清单接入。
3. **组建第一支团队。** 在「协作大厅」点「快速开始」，选择可信的项目目录，给主策和执行者分配工具，再点「创建团队」。两者可使用同一工具的独立会话。创建团队不会调用模型。
4. **运行一个小任务。** 在「运行设置」检查权限和预算。点「启动流程」，填入目标，核对预计调用次数，再点「开始执行」。
5. **验收或返工。** 点「查看交付」，检查文件和测试证据。满意就点「确认验收」，需要修改就点「退回」，选中步骤并说明原因。

> **第一次可以在空文件夹里试试这个目标**
>
> 只创建 index.html，做一个有三条示例链接的书签页。输入关键词时按标题实时搜索，忽略英文大小写，清空后恢复全部链接。不引入外部依赖，交付时说明如何验证。

## 按项目安排协作

| 设计团队 | 编排工作流程 |
| --- | --- |
| [![团队设计器中的负责人和八个直属岗位](团队设计器.png)](团队设计器.png) | [![工作流程中的规划、并行执行与人工验收](工作流程.png)](工作流程.png) |
| 拖动岗位调整汇报关系，给各会话分配工具和模型，保存为可复用模板。 | 独立任务并行执行，有依赖的步骤按顺序推进，关键节点可以停下来等你确认。 |

- **独立会话。** 每个岗位可以跨轮续接自己的上下文。[查看会话与模型设置](会话与模型.png)。
- **先检查，再合并。** 如果希望验收后再写回项目，可在有提交且干净的 Git 仓库开启隔离，为会话分配独立工作树，预览合并并执行可信的验证命令。默认共享目录下，成员会直接修改文件，退回不会自动撤销改动。
- **控制调用与返工。** 启动前查看预计调用次数，设置并行数和调用上限。中断后可继续未完成的工作。用量和费用估算取决于工具返回的数据。
- **外部 MCP 按需调用。** 会话默认只加载一个轻量网关。智能体需要 GitHub、浏览器、Blender、COMSOL、Godot 等能力时会自己发现并按需启动对应 MCP，不需要你提前勾选，也不会一次性加载全部服务。

## 从源码启动

在仓库根目录用 Node.js 24 或更高版本运行以下命令，无需安装运行时依赖。

```sh
node src/server.ts
```

保留终端窗口，按 Ctrl+C 停止服务。Windows 也可双击 `启动桌面版.cmd`。

**数据与升级。** 协作记录保存在本机，所用工具可能将提示词和项目内容发送给模型服务商并产生费用。请只使用可信项目。桌面版关闭窗口会最小化到系统托盘并继续运行任务，从托盘菜单选择退出才会停止；升级前请退出 Rooms，备份 `data/` 和 `projects/`。

[完整使用手册](docs/guide.zh-CN.md) · [更新记录](docs/changelog.zh-CN.md) · [全部版本](https://github.com/Aknpa-Kacyraho/rooms-workbench/releases) · [MIT 许可证](LICENSE)

Rooms 基于 [opencode-rooms](https://github.com/Aknpa-Kacyraho/opencode-rooms) 0.3.7 独立开发，与原插件分别使用自己的数据库，房间互不迁移、不同步。
