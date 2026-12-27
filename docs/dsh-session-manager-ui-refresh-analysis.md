# DSH 会话管理与 UI 实时刷新：分析解读汇总

> 对象：`@local/dsh-session-manager`（本仓库 `session-manager/`）
> 环境：DeepSeek Harness `0.3.0-rc.1` · Windows · Web GUI `http://127.0.0.1:52796`
> 核验时间：2026-12-27 07:00–07:09（进程 06:37:59 重启后）
> 说明：本文所有结论都来自对 `D:\DeepSeek Harness\resources\app.asar` 内源码与插件源码的逐段核对，以及重启后的实测；未核验的内容会明确标注。

---

## 1. 结论速览

- DSH 的会话列表**不是轮询出来的**，而是宿主（Host）与浏览器客户端之间的**单向事件推送 + 客户端本地账本**：宿主在会话生命周期变化时发出 `api-session/*` 事件，客户端 `ClientSessions` 订阅后对本地 `sessions.list` 做增量 upsert / remove，侧边栏通过 `list.subscribe()` 自动重绘。
- 直接改磁盘文件**不会**触发任何事件，所以插件的删除/恢复必须自己补两条通知：
  1. 删除 → 宿主 `ctx.emit('api-session/removed', sessionId)`；
  2. 恢复 → 浏览器 `ctx.sessions.refresh()`（服务侧单飞地重新拉取宿主权威列表）。
- 旧快照里这两条通知**都不存在**：`index.js` 全文没有任何 `api-session/*` 或 `ctx.emit`，`client.js:615` 的 `exports.inject` 只有 `['slots']`、没有 `sessions`，`act()` 成功后只刷新自己的面板。于是「操作成功、面板更新、侧边栏不动」。这是缺功能，不是坏调用——`apply()` 里的 `webServer` 注入和路由在旧快照里本来就是好的（`GET /session-manager/sessions` → 401 可证）。
- 另有一处环境问题：配置档里安装的是**过期快照**（00:04），与工作区源码（00:26 / 00:35）不一致，修复代码一度根本没进运行环境。现已改为指向工作区的符号链接并核对哈希。
- 重启后用户实测「可以刷新了」，与代码路径一致。但两条已知边界仍在：代理工具（tool）路径不触发浏览器刷新；多标签页同时打开时，删除靠广播事件、恢复靠发起方主动拉取，另一标签页的表现未实测。

---

## 2. 问题现象与根因

**现象**：在侧边栏面板里删除或恢复会话，操作本身成功（面板自己的列表也更新了），但 DSH 侧边栏的会话列表不动，必须刷新页面。

**根因**（以配置档里的 00:04 旧快照 `dsh-session-manager.bak-20261227` 为证据，共两条，同时成立才导致现象）：

| # | 环节 | 旧快照实况（已逐行核对） | 后果 |
|---|---|---|---|
| 1 | 宿主通知 | `index.js` 全文**没有任何** `api-session/*` 或 `ctx.emit`；`POST /delete` 与 tool `delete` 都是 `await deleteSession(...)` 后直接返回 | 删掉文件后宿主静默，浏览器收不到 `api-session/removed`，侧边栏保留幽灵行 |
| 2 | 客户端服务 | `client.js:615` 为 `exports.inject = ['slots']`，没有 `sessions`；`act()` 成功后只调自己的 `load()` | 即便宿主想通知，客户端也没有 `sessions.refresh()` 可调，无法主动重拉 |

需要澄清的两点（排查中曾误判，已否定）：

- **路由与鉴权是正常的**：旧快照 `index.js:633` 已经 `ctx.inject(['webServer'], ...)`，`registerRoute` 也在。现在 `GET /session-manager/sessions` → 401 同样证明前缀路由存活。所以「HTTP 404」从来不是本问题的原因。
- **进程时间戳不是证据**：`DeepSeek Harness.exe` PID 15384 创建于 06:37:59，晚于源码 00:26/00:35。旧快照（00:04）比源码旧，但这只是「修复没进运行环境」的旁证，不是现象的主因；主因是旧代码本身没有通知逻辑。

修复后两条链路补齐；安装方式由文件快照改为符号链接（目标即工作区目录），工作区与安装副本哈希一致（MD5：`index.js 2800833B1F5641329D2C50412768F8C1`、`client.js ACB40F7F3DA87C8EEBCF78E99C20CE77`，2026-12-27 07:08 实测）。`refreshAfter` 里仍保留的 `ctx?.events?.dispatch?.('emit', args)` 分支是旧代码遗留的兜底，`ctx.emit` 恒存在，该分支实际不会执行。

---

## 3. 架构：两个数据面，三条通道

```
┌──────────────────────────── 浏览器 (Web GUI) ─────────────────────────────┐
│                                                                          │
│  侧边栏 (dsh-client-ui-workspace)          插件面板 (client.js)          │
│    │ list.subscribe(sync)                     │ POST /session-manager/…   │
│    ▼                                          │                           │
│  ClientSessions (sessions 服务)  ◄────────────┘ ctx.sessions.refresh()   │
│    │ sessions.list = { ids, byId }            │                           │
│    │ handleSessionAdded / handleSessionRemoved│                           │
│    │ refreshList()  ← 单飞 + 栅栏             │                           │
└────┼──────────────────────────────────────────┼───────────────────────────┘
     │ 事件流（SSE/推送）：api-session/added、removed、status、activity …    │
     │ 请求/响应：remote.session.list({})、remote.archiveSession(…) …       │
┌────┼──────────────────────────────────────────┼───────────────────────────┐
│    ▼                                          ▼                           │
│  宿主 Session 控制器                    插件宿主端 (index.js)             │
│   ctx.on(session/created)  → emit(added)  prefix route /session-manager   │
│   ctx.on(session/disposed) → emit(removed) POST /delete → 备份→改→删      │
│   ctx.on(agent/status…)    → emit(status)  POST /restore → 改→写→登记     │
│   sessionQuery.listSessions() 每次读盘      ctx.emit('api-session/removed')│
└──────────────────────────────────────────────────────────────────────────┘
```

**要点**：面板自己的列表（`/session-manager/sessions`）与 DSH 侧边栏的列表（`sessions.list`）是**两份独立数据**。插件面板每次操作后调用自己的 `load()`，所以它自己总是新的；侧边栏只认宿主事件或客户端 `refresh()`，这正是「面板刷新了、侧边栏不动」的原因。

---

## 4. 原生机制拆解

### 4.1 事件白名单与转发（`dsh-api-remotes/lib/index.js`）

宿主事件经 `API_REMOTE_FORWARDED_EVENTS` 白名单转发到客户端，`remoteEventSource(ctx)` 对每个条目注册 `ctx.on(event, (...args) => queue.push({event, args, resources}))`。白名单中含：

| 事件 | 携带 | 资源域 |
|---|---|---|
| `api-session/added` | 完整 summary 对象 | `s => s.sessionId` |
| `api-session/removed` | `sessionId` 字符串 | 同上 |
| `api-session/status` | `sessionId, running` | 同上 |
| `api-session/activity` | `sessionId, timestamp` | 同上 |
| `api-session/error` | `sessionId, error` | 同上 |

`assertJsonArgs` 要求参数是**无损 JSON**。因此任何插件想复用这套事件，必须发出结构完全一致的对象/字符串，否则参数校验会失败。`RemoteEventQueue.iterate(signal, cleanup)` 是 pull 驱动的 `AsyncIterable`，即事件「排队 → 客户端拉取」。

### 4.2 宿主发出点（`dsh-api-session-controller/lib/index.js`）

```js
ctx.on("session/created", s => ctx.emit("api-session/added", this.listState.summaryFor(s)));
ctx.on("session/disposed", s => ctx.emit("api-session/removed", s.id));
// agent/created、agent/disposed → publishAgentAvailability → 再发一次 api-session/added
// session/event 且 event.type==="user/message" 且 source.kind==="user" → api-session/activity
// agent/status → api-session/status；agent/error → api-session/error
```

### 4.3 客户端订阅与本地账本（`dsh-api-session-controller/lib/client.js` + `.../sessions/`）

```js
ctx.remote.$on('api-session/added',   s  => sessions.handleSessionAdded(s));
ctx.remote.$on('api-session/removed', id => sessions.handleSessionRemoved(id));
ctx.remote.$on('api-session/status',  (sessionId, running) => …);
rootCtx.reflect.provide('sessions', this, void 0);   // 服务名 sessions
```

- `handleSessionAdded` → `mergeSummary` → `recordMutation({kind:'upsert', summary})`
- `handleSessionRemoved` → `recordMutation({kind:'remove', sessionId})`（子代理等持久会话走 `kind:'status'`）
- 客户端**没有** `setInterval` / `visibilitychange` 轮询。

`refreshList()` 的两个关键设计：

```js
if (this.listInflight !== null) return this.listInflight;   // 单飞
const mutations = []; this.listMutations = mutations;      // 栅栏
… const result = await this.remote.session.list({});
if (this.listMutations !== mutations) return;               // 拉取期间有新事件 → 放弃本次结果
if (result.ok) { const baseline = this.listPhase === 'pending'
    ? [...result.value.items] : mergeOrderedBaseline(established, result.value.items);
  this.summaries = mutations.reduce(applyMutation, baseline); }
```

即：拉取是幂等的、可合并的；如果在飞期间又来了事件，本次基线结果被丢弃，避免把旧快照写回。

### 4.4 侧边栏派生（`dsh-client-ui-workspace/lib/client.js`）

```js
start() { const stops = [
  this.sessions.list.subscribe(sync),      // 会话账本变化
  this.workspaces.list.subscribe(sync),    // 工作区成员关系变化
  this.status.subscribe(sync),
  this.limit.subscribe(sync) ]; … }

function groupByWorkspace(list, workspaces, archived, archivedFilter, ungroupedOrder) {
  for (const workspace of workspaces)
    for (const id of workspace.sessionIds) {
      const summary = list.byId[id]; if (!summary) continue;
      if (!sessionVisible(summary, current, archived, archivedFilter)) continue;
      members.push(summary); }
  // 另有 list.ids 中不在任何 workspace.sessionIds 的「stray」行
}
```

结论：侧边栏同时依赖**会话账本**（`list.byId` / `list.ids`）与**工作区成员关系**。只改会话账本而不动 `workspace.json` 的 `sessionIds`，行不会消失；反之亦然。插件删除时两步都做（先备份 → 从 `workspace.json` 移除成员 → 删文件），恢复时也重新登记，所以两侧都自洽。

### 4.5 两类原生写路径

| 路径 | 代表操作 | 客户端如何得知 |
|---|---|---|
| **推送型** | 新建会话、会话销毁 | 宿主 `session/created` / `session/disposed` → `api-session/added` / `removed` 事件 |
| **响应回显型** | 归档 / 取消归档 / 归档全部 | 客户端在 `archiveSession()` 里直接 `installArchived(result.value.archivedSessionIds)`；宿主 `archiveSession()` 的返回值就是全量 `archivedSessionIds` |

**没有任何宿主 API 可以「按 id 删除一个会话」。** 核对宿主 `archiveSession(request)` 之外的方法集，只有 archive / unarchive / archiveAll / pin 等，没有 remove / delete。这是插件必须直接操作磁盘的根本原因，也是它必须自己补通知的原因。

### 4.6 列表权威来源

`ApiSessionList.list(signal)` 内 `const records = await this.ctx.sessionQuery.listSessions(signal)` —— **每次 list 都重读磁盘**，live 会话用 `summaryFor(live)`，冷会话用 `summarizeCold(record)`。所以只要客户端主动 `refresh()`，就能看到磁盘上的真实状态；不存在「宿主缓存了旧列表」。

---

## 5. 插件的接入点与三条链路

### 5.1 宿主侧（`index.js`）

- 路由注册：`apply()` 内 `ctx.inject(['webServer'], scope => registerRoute(scope, home))`；`registerRoute` 用 `ctx.webServer.register({name:'session-manager', kind:'prefix', path:'/session-manager', handler})`。路由由 Web 服务统一鉴权，未鉴权请求返回 **401**（已实测：`GET /session-manager/sessions` → 401；未知路径 `/definitely-not-a-route-xyz123` → 404，说明前缀路由已注册）。
- 事件出口：

```js
export function refreshAfter(ctx, kind, sessionId) {
  if (kind !== 'delete') return;
  ctx.emit('api-session/removed', sessionId);   // 与宿主 session/disposed 同一形态
  // 旧代码遗留的兜底分支 ctx?.events?.dispatch?.(...) 因 ctx.emit 恒存在而不执行
}
```

调用点共四处：`index.js:505`（HTTP `POST /delete`）、`:517`（HTTP `POST /restore`，restore 走 no-op，由客户端 `refresh` 兜底）、`:607`（tool `delete`）、`:613`（tool `restore`，同为 no-op）。

### 5.2 客户端侧（`client.js`）

- `exports.inject = ['slots','sessions']` —— 声明依赖后 `ctx.sessions` 才可用。
- `syncHost()`：取 `ctx.sessions.refresh()`，`catch` 兜底；`act(kind, payload)` 成功后 `if (kind !== 'backup') syncHost();`。

### 5.3 时序

**删除（面板发起）**

```
用户点删除 → POST /session-manager/delete
  ├─ 宿主: backupSession(写备份目录) → 改 workspace.json(sessionIds 移除) → 删会话文件
  ├─ 宿主: ctx.emit('api-session/removed', id)  ──► 事件队列 ──► 所有已连接客户端
  │      └─ 客户端: handleSessionRemoved(id) → 账本 remove → list.subscribe → 侧边栏移除该行
  └─ 响应返回 → 客户端 syncHost(): sessions.refresh() → remote.session.list({}) → 权威重拉 → 合并
面板: load() 重新拉自己的 /sessions
```

**恢复（面板发起）**

```
用户点恢复 → POST /session-manager/restore
  ├─ 宿主: 校验不覆盖 → 重建投影缓存 → 写回会话文件 → workspace.json 重新登记
  ├─ 宿主: refreshAfter('restore') 是 no-op（没有可挂载的 live session 可发 added）
  └─ 响应返回 → 客户端 syncHost(): sessions.refresh() → remote.session.list({}) → 新行出现
```

**备份**：纯导出，不改变任何列表状态，`act` 不调 `syncHost()`（省一次网络往返）。

**代理工具路径**（`session_manager` tool）：宿主侧同样 emit `api-session/removed`，但 tool 不走浏览器 `act()`，因此**不会**触发 `sessions.refresh()`。文档与 README 中已如实写明「重开面板或刷新页面即可看到变化」。

---

## 6. 五类操作对比

| 操作 | 发起方 | 宿主通知 | 浏览器侧更新 | 是否动磁盘 |
|---|---|---|---|---|
| 新建会话 | DSH 原生 | `session/created` → `api-session/added` | 事件驱动，实时 | 是 |
| 归档 / 取消归档 | DSH 原生 | 无事件；**响应回显** `archivedSessionIds` | `installArchived()` 本地安装 | 是（workspace.json） |
| 删除（面板） | 插件 | `ctx.emit('api-session/removed')` + 客户端 `refresh()` | 事件 + 主动拉取 | 是 |
| 恢复（面板） | 插件 | 无（客户端 `refresh()`） | 主动拉取 | 是 |
| 删除/恢复（tool） | 插件 | 仅 delete 有 emit | **无刷新**（已知限制） | 是 |

---

## 7. 故障复盘与教训

1. **旧代码根本没有通知逻辑**：备份快照里 `index.js` 无任何 `api-session/*` 或 `ctx.emit`，`client.js` 的 `inject` 只有 `['slots']`。所以修复是**补功能**，不是「修一个坏掉的调用」。事后看，早期把 `ctx.events.dispatch` 当根因是错的——那是新写的兜底分支，不是旧代码。
2. **`inject` 决定服务可见性**：客户端缺 `sessions` 就取不到服务，无法调 `refresh()`。宿主端 `webServer` 旧快照里本来就有，不是本次问题点。
3. **安装副本 ≠ 工作区**：配置档曾以文件快照安装插件（00:04），导致「源码改了、运行环境没改」。现改为符号链接，并核对哈希。教训：每次改动后同时核对 mtime 与哈希，而不是只看工作区文件。
4. **进程时间戳不是证据**：`DeepSeek Harness.exe` PID 15384 创建于 06:37:59，晚于源码 00:26/00:35；它只能说明「重启后加载的是新代码」，不能用来解释旧问题。时间线要按「安装副本 → 源码 → 进程」三者对齐看。
5. **无删除 API 是结构性事实**：这不是插件写得绕，而是宿主只暴露归档语义。因此「事件补发 + 主动 refresh」是唯一正确姿势。
6. **工具路径比面板路径弱**：tool 的 delete 只发事件、tool 的 restore 什么都不发，浏览器侧都不会主动 `refresh()`。README 原先把「代理工具」说成与面板等价，实测不成立，已修正。

---

## 8. 验证方法与本次实测记录

**代码核对**（2026-12-27 07:00–07:03，进程重启后）：

- `node --check session-manager/index.js`、`client.js` → 通过。
- 哈希一致（MD5，2026-12-27 07:08 实测，工作区 = 安装符号链接指向）：`index.js 2800833B1F5641329D2C50412768F8C1`、`client.js ACB40F7F3DA87C8EEBCF78E99C20CE77`。
- 路由存活：`GET /session-manager/sessions` → 401（鉴权在，路由在）；`GET /definitely-not-a-route-xyz123` → 404。
- 事件链路：宿主 `session/created`、`session/disposed` 的 emit 形态与 `refreshAfter` 的 emit 完全同形；客户端 `$on('api-session/added'|'removed')` 已确认。
- 刷新链路：`service.js` 的 `refresh()` → `manager.refreshList()` → `remote.session.list({})`，已确认。
- 归档链路：客户端 `archiveSession()` 的 `installArchived(result.value.archivedSessionIds)` 与宿主返回值 `{ archivedSessionIds: [...] }` 已确认。
- 侧边栏：`groupByWorkspace` 同时读 `list.byId` 与 `workspace.sessionIds`，已确认。
- 进程：`DeepSeek Harness.exe` PID 15384 创建于 06:37:59，晚于源码 00:26/00:35，即重启后加载的是修复后的代码。
- 旧快照核对：备份 `dsh-session-manager.bak-20261227` 中 `index.js` 无 `api-session`/`emit`，`client.js:615` 为 `exports.inject = ['slots']`；`index.js:633` 已有 `ctx.inject(['webServer'], ...)`。两条根因由此确认。

**用户实测**：重启后「可以刷新了」。

**建议的验收步骤**（可重复）：

1. 面板删除一个不重要的会话 → 侧边栏该行**立即**消失，无需刷新页面；
2. 面板恢复刚删除的备份 → 侧边栏该行**立即**回来；
3. 打开第二个标签页，在第一个标签页删除 → 按源码，删除走广播事件，第二个标签页也应消失；恢复只影响发起方，第二个标签页要靠刷新。**这两条多标签页行为未实测**，若不回来刷新一下即可（属已知限制）；
4. 用 `session_manager` 工具删除 → 面板重开或页面刷新后可见。

---

## 9. 边界与限制

- **tool 路径比面板路径弱**：tool 的 delete 会在宿主发出 `api-session/removed`，但浏览器侧没有 `act()` 去调 `sessions.refresh()`；tool 的 restore 连事件都没有。两条 tool 路径都要重开面板或刷新页面才见变化。若要补齐，可在宿主侧为 restore 也补一条「恢复后让客户端拉取」的机制，但 `api-session/added` 需要完整 summary，手工构造会得到半空行（源码注释明确指出），所以当前选择客户端拉取。
- **多标签页恢复**：`refresh()` 只影响发起方客户端；其他标签页靠事件，而 restore 没有事件。属已知限制，刷新即可。
- **事件参数必须无损 JSON**：`assertJsonArgs` 会校验，插件补发事件时字段形状必须与宿主一致。
- **删除前强制备份**：`deleteSession` 先备份再改 `workspace.json` 再删文件，任何一步失败都不会留下悬空成员；备份在 `<DSH_HOME>/session-manager/backups/`，没有硬删除。

---

## 10. 源码索引

| 文件 | 关注点 |
|---|---|
| `dsh-api-session-controller/lib/index.js` | 宿主发出 `api-session/added|removed|status|activity|error` |
| `dsh-api-session-controller/lib/client.js` | 客户端 `$on(...)` 订阅、`provide('sessions')` |
| `dsh-api-session-controller/lib/types/client/sessions/service.js` | `refresh()` → `refreshList()` |
| `dsh-api-session-controller/lib/types/client/sessions/manager.js` | 单飞、栅栏、`applyMutation`、`handleSessionAdded/Removed` |
| `dsh-api-session-controller/lib/types/list.js` | `list()` 每次读盘；`summarizeCold` |
| `dsh-api-remotes/lib/index.js` | 事件白名单、`assertJsonArgs`、`RemoteEventQueue` |
| `dsh-api-workspace-controller/lib/client.js` | `archiveSession` 的响应回显 `installArchived` |
| `dsh-api-workspace-controller/lib/index.js` | 宿主 `archiveSession` 返回 `archivedSessionIds` |
| `dsh-client-ui-workspace/lib/client.js` | 侧边栏 `list.subscribe`、`groupByWorkspace` |
| `session-manager/index.js` | 插件宿主：路由、`deleteSession`/`restoreSession`、`refreshAfter` |
| `session-manager/client.js` | 插件客户端：`syncHost`、`act`、`inject` |

> 说明：asar 内路径相对 `D:\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\`；插件路径相对本仓库。
