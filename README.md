# dsh-session-manager

**English** | [简体中文](README.zh.md)

Session manager for DeepSeek Harness — browse, search, back up, delete and restore every session on this machine from the sidebar, **without touching the DSH install**.

DeepSeek Harness ships with a session list, but it has no in-app way to clean up old sessions, snapshot one before a risky refactor, or bring a deleted session back. `dsh-session-manager` adds that as a regular plugin: no patching `app.asar`, no external database, no daemon.

## Features

- **List** every session on disk with title, last activity time, project directory and status flags, newest first.
- **Search** sessions by title, id or project directory.
- **Back up** a session to a portable `session-manager/backups/<id>@<stamp>/` folder (`session/` + `projection.json` + `manifest.json`).
- **Restore** a backup back into the session store, re-registering it in `workspace.json`.
- **Delete** safely: the session is backed up first, then removed from `workspace.json`, then its files are removed — a partial failure can never leave a dangling membership entry, and every delete is reversible from its backup. Deleting is refused while the session is **opened/activated in DSH** (a live Agent exists), because removing a live session's files leaves the open view and the sidebar out of sync.
- **Titles survive backups**: each backup manifest records the session's original title, so the backups list shows the real title instead of a bare session id (older manifests without a title are resolved from the backed-up projection).
- **Keep the host UI in sync**: after a delete or restore the plugin asks DSH to refresh its own session list, so a deleted session disappears from the sidebar without a page reload.
- **Sidebar button + agent tool**: the same operations are available to the agent as `session_manager`, and to you as a sidebar-foot button.

The `session_manager` agent tool exposes the actions `list`, `search`, `backup`, `delete`, `restore` and `backups`, with an optional `filter` (`all` / `active` / `archived`) and `limit`.

## Install

Drop the folder into your DSH profile's plugin directory and enable it:

```
<profile>/plugins/dsh-session-manager/
```

The bundle layer is `cordis.patch.yml`; it contributes one authenticated HTTP API under `/session-manager`, one agent tool (`session_manager`) and one sidebar-foot button. It patches no base row, so it is a pure insert and uninstalling it is a no-op.

## Requirements

- DeepSeek Harness `^0.4.0-rc.1`
- Node.js 22+

## Layout

| File | Purpose |
| --- | --- |
| `index.js` | Host side: HTTP API under `/session-manager`, the `session_manager` agent tool, backup/restore/delete logic. |
| `client.js` | Web client: sidebar button and session panel, written in the lazy-CJS bundle protocol. |
| `cordis.patch.yml` | Bundle layer that mounts the plugin. |
| `locale/` | `zh.json` / `en.json` metadata for the plugin list. |
| `scripts/` | `smoke.mjs` and `roundtrip.mjs` — backup→delete→restore round-trip check. |
| `icon.svg` | Plugin icon. |

## How deletion and the session list interact

DSH keeps its own session list in the web client, fed by the host catalog. Editing or removing files on disk does not notify that list — the host re-reads the corpus on every `list`, but the browser only pulls when something tells it to. So the plugin always refreshes its own panel, and additionally nudges the **DSH sidebar**:

1. the panel reloads `/session-manager/sessions`, so the panel you are looking at is always current;
2. after a **delete**, the host emits `api-session/removed` with the session id — the same event the session controller emits when a session is disposed — and every connected browser drops the row immediately;
3. after a **restore**, there is no attached session to build a summary from (and `api-session/added` expects a full summary object, so a hand-built one would produce a half-empty row), so the plugin calls the client's `sessions.refresh()`, which pulls the authoritative list from the disk-backed host catalog.

If you drive the plugin from the `session_manager` agent tool instead of the panel, the host event is still emitted on delete, but the browser-side `sessions.refresh()` is not called (and the tool's restore emits no event at all) — reopen the panel or reload the page to see the change. This asymmetry is intentional: `api-session/added` expects a complete summary object, which the plugin cannot safely build from the tool side.

Closing the panel with `×` only hides it. The request already sent to the host keeps running to completion, and the backup is written *before* anything is removed — so closing the panel mid-delete cannot lose a session or leave a half-written record. Reopen the panel to see the final state.

## Safety

- Every mutation writes `workspace.json` and the projection cache atomically (temp file + rename).
- Delete backs the session up first, removes membership second, files third.
- Restore refuses to overwrite an existing session directory and re-creates the projection cache from the backup before re-registering the session.
- Nothing is ever hard-deleted: backups live under `<DSH_HOME>/session-manager/backups/` until you remove them yourself.

## License

MIT
