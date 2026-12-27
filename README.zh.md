# dsh-session-manager

[English](README.md) | **简体中文**

DeepSeek Harness 的会话管理插件——从侧边栏查看、搜索、备份、删除与恢复本机的全部会话，**无需改动 DSH 安装目录**。

DeepSeek Harness 自带会话列表，但没有应用内清理旧会话、在危险重构前给会话拍快照、或找回已删除会话的办法。`dsh-session-manager` 把这些做成一个普通插件：不补丁 `app.asar`，不引入外部数据库，也不常驻后台进程。

## 功能

- **列表**：列出磁盘上的全部会话，显示标题、最近活动时间、项目目录与状态标记，最新的排在最前。
- **搜索**：按标题、会话 id 或项目目录筛选会话。
- **备份**：把一个会话导出到可移植的 `session-manager/backups/<id>@<stamp>/` 目录（含 `session/`、`projection.json`、`manifest.json`）。
- **恢复**：把备份写回会话存储，并在 `workspace.json` 中重新登记。
- **安全删除**：先备份、再从 `workspace.json` 移除成员关系、最后删除文件——中途失败不会留下悬空的成员条目，而且每次删除都可以从备份还原。若会话**当前在 DSH 中处于打开/激活状态**（存在活的 Agent），删除会被拒绝：直接删掉正在打开的会话文件会让已打开的视图和侧边栏失去同步。
- **备份保留标题**：每份备份的 `manifest.json` 记录会话的原始标题，备份列表显示真实标题而不是裸会话 id（旧清单没有标题时，从备份里的 projection 快照还原）。
- **同步宿主界面**：删除或恢复后，插件会请 DSH 刷新它自己的会话列表，侧边栏无需刷新页面即可更新。
- **侧边栏按钮 + 代理工具**：同一组操作既提供给代理的 `session_manager` 工具，也提供给侧边栏底部的按钮。

`session_manager` 工具提供 `list`、`search`、`backup`、`delete`、`restore`、`backups` 动作，可选参数 `filter`（`all` / `active` / `archived`）与 `limit`。

## 安装

把整个目录放进 DSH 配置档的插件目录并启用：

```
<profile>/plugins/dsh-session-manager/
```

Bundle 层是 `cordis.patch.yml`：它在 `/session-manager` 下提供一个带鉴权的 HTTP API、一个代理工具（`session_manager`）和一个侧边栏底部按钮。它不改动任何基础行，属于纯插入，卸载即无副作用。

## 环境要求

- DeepSeek Harness `^0.4.0-rc.1`
- Node.js 22+

## 目录结构

| 文件 | 用途 |
| --- | --- |
| `index.js` | 宿主侧：`/session-manager` 下的 HTTP API、`session_manager` 代理工具，以及备份 / 恢复 / 删除逻辑。 |
| `client.js` | Web 客户端：侧边栏按钮与会话面板，按懒加载 CJS bundle 协议编写。 |
| `cordis.patch.yml` | 挂载本插件的 bundle 层。 |
| `locale/` | 插件列表用的 `zh.json` / `en.json` 元数据。 |
| `scripts/` | `smoke.mjs` 与 `roundtrip.mjs`——备份→删除→恢复 的往返校验。 |
| `icon.svg` | 插件图标。 |

## 删除与会话列表如何联动

DSH 自己在 Web 客户端里维护一份会话列表，数据来自宿主目录。直接改磁盘上的文件并不会通知这份列表——宿主每次 `list` 都会重新读磁盘，但浏览器只在被通知时才重新拉取。所以插件总会刷新自己的面板，并额外通知 **DSH 侧边栏**：

1. 面板重新加载 `/session-manager/sessions`，你正在看的面板始终是最新的；
2. **删除**后，宿主发出带会话 id 的 `api-session/removed`——与会话被销毁时会话控制器发出的是同一个事件——所有已连接的浏览器会立即移除该行；
3. **恢复**后没有可用的已挂载会话来生成摘要（而 `api-session/added` 需要完整的 summary 对象，手工拼一个会得到半空行），因此插件调用客户端的 `sessions.refresh()`，从以磁盘为准的宿主目录拉取权威列表。

只有**面板**路径会同时走到第 2 步和第 3 步。若通过 `session_manager` 代理工具操作，宿主侧 `api-session/removed` 照常发出，但浏览器侧不会调用 `sessions.refresh()`（tool 的恢复更是没有任何通知），重开面板或刷新页面才能看到变化。这个不对称是有意的：`api-session/added` 要求完整 summary，插件无法从工具侧安全地构造一个。

用 `×` 关闭面板只是隐藏它。已经发给宿主的请求会继续跑完，而且备份是在删除任何东西**之前**写好的——所以在删除途中关掉面板既不会丢会话，也不会留下写了一半的记录。重新打开面板即可看到最终结果。

## 安全性

- 所有写操作都通过「临时文件 + 改名」原子地更新 `workspace.json` 与投影缓存。
- 删除顺序是：先备份会话 → 再移除成员关系 → 最后删文件。
- 恢复时拒绝覆盖已存在的会话目录，并先按备份重建投影缓存，再重新登记会话。
- 不提供硬删除：备份保存在 `<DSH_HOME>/session-manager/backups/` 下，直到你自己清掉。

## 许可证

MIT
