# dsh-session-manager

Session manager for DeepSeek Harness — browse, search, back up, delete and restore every session on this machine from the sidebar, **without touching the DSH install**.

DeepSeek Harness ships with a session list, but it has no in-app way to clean up old sessions, snapshot one before a risky refactor, or bring a deleted session back. `dsh-session-manager` adds that as a regular plugin: no patching `app.asar`, no external database, no daemon.

## Features

- **List** every session on disk with title, last activity time, project directory and status flags, newest first.
- **Search** sessions by title, id or project directory.
- **Back up** a session to a portable `backup/<id>/` folder (`projection.json` + `manifest.json`), with a timestamp.
- **Restore** a backup back into the session store, re-registering it in `workspace.json`.
- **Delete** safely: the session is removed from `workspace.json` first, so a partial failure can never leave a dangling membership entry.
- **Sidebar button + agent tool**: the same operations are available to the agent as `session_manager`, and to you as a sidebar-foot button.

The `session_manager` agent tool exposes the actions `list`, `search`, `backup`, `delete`, `restore` and `backups`, with an optional `filter` (`all` / `active` / `archived`).

## Install

Drop the folder into your DSH profile's plugin directory and enable it:

```
<profile>/plugins/dsh-session-manager/
```

The bundle layer is `cordis.patch.yml`; it contributes one authenticated HTTP API under `/session-manager`, one agent tool (`session_manager`) and one sidebar-foot button. It patches no base row, so it is a pure insert and uninstalling it is a no-op.

## Requirements

- DeepSeek Harness `^0.3.0-rc.1`
- Node.js 22+

## Layout

| File | Purpose |
| --- | --- |
| `index.js` | Host side: HTTP API under `/session-manager`, the `session_manager` agent tool, backup/restore/delete logic. |
| `client.js` | Web client: sidebar button and session panel, written in the lazy-CJS bundle protocol. |
| `cordis.patch.yml` | Bundle layer that mounts the plugin. |
| `locale/` | `zh.json` / `en.json` metadata for the plugin list. |
| `scripts/` | `smoke.mjs` and `roundtrip.mjs` — backup→restore round-trip check. |
| `icon.svg` | Plugin icon. |

## Safety

- Mutations write `workspace.json` and the projection cache atomically.
- Delete removes membership first, then files.
- Restore re-creates the projection cache from the backup before re-registering the session.

## License

MIT
