// Host half of the DSH session manager.
//
// Zero-dependency ESM: no imports from @deepseek-ai packages, so the same file
// loads from a profile's node_modules and from a linked workspace directory.
// It registers an authenticated JSON API under /session-manager/* and one agent
// tool, session_manager, whose operations the sidebar UI calls over the API.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

export const name = 'session-manager'
export const inject = []

const API_PREFIX = '/session-manager'

// ---------------------------------------------------------------------------
// live session guard
// ---------------------------------------------------------------------------

/**
 * Whether a session is currently opened/activated in the running DSH host.
 *
 * A session opened in the desktop app is attached as a live Agent in
 * `ctx.agents`; a session that was never opened (only persisted on disk) has
 * no Agent. Deleting a live session's files leaves the open view and the
 * sidebar out of sync, so deletion is refused while the Agent exists.
 *
 * @returns {boolean} true when the session has a live Agent right now.
 */
export function isSessionLive(ctx, sessionId) {
  if (!ctx || !sessionId) return false
  const agents = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents
  if (!agents || typeof agents.get !== 'function') return false
  try {
    return agents.get(sessionId) !== undefined
  } catch {
    return false
  }
}

/** Error raised when a delete is refused because the session is live. */
export class SessionLiveError extends Error {
  constructor(sessionId) {
    super(`会话当前已激活/正在桌面端打开（${sessionId}），已停止删除。请先在 DSH 中关闭或切换到其他会话后再删除。`)
    this.name = 'SessionLiveError'
    this.code = 'SESSION_LIVE'
    this.sessionId = sessionId
  }
}

// ---------------------------------------------------------------------------
// storage resolution
// ---------------------------------------------------------------------------

/** The harness home: DSH_HOME wins, then the platform default. */
export function resolveHome(configHome) {
  if (typeof configHome === 'string' && configHome.trim() !== '') return path.resolve(configHome)
  const env = process.env.DSH_HOME
  if (env && env.trim() !== '') return path.resolve(env)
  return path.join(os.homedir(), '.dsh')
}

/** Decode the `~XXXX` escapes used for directory names (encodeSegment's inverse). */
function decodeSegment(raw) {
  return raw.replace(/~([0-9A-Fa-f]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
}

/** The session id form used on disk: bare uuid dirs are accepted as-is. */
function canonicalSessionId(id) {
  const raw = String(id ?? '').trim()
  if (raw === '') return ''
  return raw
}

function isValidSessionId(id) {
  return /^[A-Za-z0-9._-]+$/.test(id)
}

function zstdAvailable() {
  return typeof zlib.zstdDecompressSync === 'function'
}

// ---------------------------------------------------------------------------
// listing
// ---------------------------------------------------------------------------

/**
 * Walk `sessions/<project>/<session>/` and yield one record per session dir.
 * Reads only the first decompressed line (the session header) of each log:
 * zstd decompresses lazily, so a multi-MB log costs a few KB of work.
 */
async function scanSessionDirs(home) {
  const root = path.join(home, 'sessions')
  const out = []
  let projects = []
  try {
    projects = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const proj of projects) {
    if (!proj.isDirectory()) continue
    const projDir = path.join(root, proj.name)
    let sessions = []
    try {
      sessions = await fsp.readdir(projDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const s of sessions) {
      if (!s.isDirectory()) continue
      const sessionDir = path.join(projDir, s.name)
      let files = []
      try {
        files = await fsp.readdir(sessionDir)
      } catch {
        continue
      }
      const logFile = files.find((f) => f.endsWith('.jsonl.zstd')) || files.find((f) => f.endsWith('.jsonl'))
      let stat = null
      try {
        stat = await fsp.stat(path.join(sessionDir, logFile ?? ''))
      } catch {
        stat = await fsp.stat(sessionDir).catch(() => null)
      }
      out.push({
        id: s.name,
        projectSlug: proj.name,
        dir: sessionDir,
        logFile,
        size: stat ? stat.size : 0,
        mtimeMs: stat ? stat.mtimeMs : 0,
        header: null,
      })
    }
  }
  return out
}

/** Decompress just enough of a zstd log to read its first JSON line. */
function readLogHeader(file) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    if (typeof zlib.createZstdDecompress !== 'function') {
      finish(null)
      return
    }
    const dec = zlib.createZstdDecompress()
    let acc = Buffer.alloc(0)
    const timer = setTimeout(() => {
      try {
        dec.destroy()
      } catch {}
      finish(null)
    }, 4000)
    dec.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk])
      const nl = acc.indexOf(10)
      if (nl >= 0) {
        clearTimeout(timer)
        const line = acc.subarray(0, nl).toString('utf8')
        try {
          dec.destroy()
        } catch {}
        try {
          finish(JSON.parse(line))
        } catch {
          finish(null)
        }
      } else if (acc.length > 1_000_000) {
        clearTimeout(timer)
        try {
          dec.destroy()
        } catch {}
        finish(null)
      }
    })
    dec.on('error', () => {
      clearTimeout(timer)
      finish(null)
    })
    dec.on('end', () => {
      clearTimeout(timer)
      if (acc.length > 0) {
        try {
          finish(JSON.parse(acc.toString('utf8').split('\n')[0]))
        } catch {
          finish(null)
        }
      } else finish(null)
    })
    fs.createReadStream(file).pipe(dec)
  })
}

/** Read the projection cache for a session (titles, stats, last prompt). */
async function readProjection(home, id) {
  const dir = path.join(home, 'storages', 'session_projcache', 'sessions')
  const bare = id.replace(/^session-/, '')
  for (const candidate of [id, bare]) {
    const p = path.join(dir, candidate + '.json')
    try {
      const text = await fsp.readFile(p, 'utf8')
      const j = JSON.parse(text)
      const rows = j?.record?.rows || {}
      const val = (k) => rows[k]?.val ?? null
      return {
        title: val('title'),
        titleSnapshot: val('titleSnapshot'),
        sessionStats: val('sessionStats'),
        listMetadata: val('sessionListMetadata'),
        workingDirectory: val('workingDirectory'),
        createdAt: j?.record?.identity?.createdAt ?? null,
      }
    } catch {
      continue
    }
  }
  return null
}

/**
 * Build the full session inventory: one entry per on-disk session, enriched
 * with workspace.json membership/archive state and the projection cache.
 */
export async function listSessions(home, options = {}) {
  const { workspaceState } = options
  const ws = workspaceState ?? (await readWorkspaceState(home))
  const archived = new Set(ws.global.archivedSessionIds || [])
  const pinned = new Set(ws.global.pinnedSessionIds || [])

  const membership = new Map() // sessionId -> { workspaceId, workspaceTitle, workspacePath }
  for (const [wid, w] of Object.entries(ws.tables.workspaces || {})) {
    for (const sid of w.sessionIds || []) {
      membership.set(sid, {
        workspaceId: wid,
        workspaceTitle: w.title ?? null,
        workspacePath: workspaceDirectory(ws, w),
      })
    }
  }

  const dirs = await scanSessionDirs(home)
  const results = []
  for (const d of dirs) {
    const header = d.logFile ? await readLogHeader(path.join(d.dir, d.logFile)) : null
    const proj = await readProjection(home, d.id)
    const sessionId = header?.id ?? d.id
    const mem = membership.get(sessionId) ?? null
    const title =
      (typeof proj?.title === 'string' && proj.title.trim()) ||
      (typeof proj?.titleSnapshot === 'string' && proj.titleSnapshot.trim()) ||
      (typeof proj?.titleSnapshot?.title === 'string' && proj.titleSnapshot.title.trim()) ||
      ''
    results.push({
      id: sessionId,
      dir: d.dir,
      projectSlug: d.projectSlug,
      logFile: d.logFile,
      size: d.size,
      mtimeMs: d.mtimeMs,
      createdAt: header?.createdAt ?? proj?.createdAt ?? null,
      cwd: header?.cwd ?? proj?.workingDirectory ?? null,
      agentPreset: header?.agentPreset ?? null,
      isSeeded: header?.isSeeded ?? null,
      archived: archived.has(sessionId),
      pinned: pinned.has(sessionId),
      workspace: mem,
      title,
      stats: proj?.sessionStats ?? null,
      lastPromptAt: proj?.listMetadata?.lastPromptAt ?? null,
      hasProjection: proj !== null,
    })
  }

  // newest first; sessions without a timestamp sink to the bottom
  results.sort((a, b) => {
    const ta = a.lastPromptAt ?? a.createdAt ?? 0
    const tb = b.lastPromptAt ?? b.createdAt ?? 0
    return tb - ta
  })
  return results
}

// ---------------------------------------------------------------------------
// workspace.json
// ---------------------------------------------------------------------------

export async function readWorkspaceState(home) {
  const p = path.join(home, 'storages', 'workspace.json')
  const text = await fsp.readFile(p, 'utf8')
  const j = JSON.parse(text)
  if (!j.global) j.global = {}
  if (!Array.isArray(j.global.archivedSessionIds)) j.global.archivedSessionIds = []
  if (!Array.isArray(j.global.pinnedSessionIds)) j.global.pinnedSessionIds = []
  if (!j.tables) j.tables = {}
  if (!j.tables.workspaces) j.tables.workspaces = {}
  if (!j.tables.environments) j.tables.environments = {}
  return j
}

/**
 * DSH 0.4 (workspace storage v3): a workspace no longer carries a `path`.
 * Its `defaultEnvironmentId` names an environment whose `resources` list the
 * directories it owns, the first being the main directory. Older stores
 * (v2) still carry `path` directly, so keep that as a fallback.
 */
export function workspaceDirectory(ws, workspace) {
  const environments = ws?.tables?.environments ?? {}
  const envId = workspace?.defaultEnvironmentId
  const env = envId ? environments[envId] : null
  const dir = (env?.resources ?? []).find((r) => r && r.kind === 'dir' && typeof r.path === 'string')
  if (dir) return dir.path
  return typeof workspace?.path === 'string' ? workspace.path : null
}

/** Atomic write: temp file in the same directory, then rename over the target. */
async function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fsp.rename(tmp, file)
}

async function writeWorkspaceState(home, state) {
  const p = path.join(home, 'storages', 'workspace.json')
  await writeJsonAtomic(p, state)
}

// ---------------------------------------------------------------------------
// backup / restore / delete
// ---------------------------------------------------------------------------

function backupRoot(home) {
  return path.join(home, 'session-manager', 'backups')
}

async function copyDir(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true })
  await fsp.cp(src, dest, { recursive: true, force: false, errorOnExist: true })
}

function projectionFile(home, id) {
  const bare = id.replace(/^session-/, '')
  return path.join(home, 'storages', 'session_projcache', 'sessions', bare + '.json')
}

async function fileExists(p) {
  try {
    await fsp.access(p)
    return true
  } catch {
    return false
  }
}

/**
 * Back up one session into `<home>/session-manager/backups/<id>-<stamp>/`:
 * the session directory, its projection cache, and a manifest describing where
 * it lived so restore can put it back exactly where it came from.
 */
export async function backupSession(home, sessionId) {
  const id = canonicalSessionId(sessionId)
  if (!isValidSessionId(id)) throw new Error(`invalid session id: ${sessionId}`)
  const dirs = await scanSessionDirs(home)
  const dir = dirs.find((d) => d.id === id || d.header?.id === id)
  if (!dir) throw new Error(`session not found on disk: ${id}`)

  const ws = await readWorkspaceState(home)
  let membership = null
  for (const [wid, w] of Object.entries(ws.tables.workspaces || {})) {
    if ((w.sessionIds || []).includes(id)) {
      membership = { workspaceId: wid, workspacePath: workspaceDirectory(ws, w) }
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const root = backupRoot(home)
  const backupDir = path.join(root, `${id}@${stamp}`)
  await fsp.mkdir(backupDir, { recursive: true })

  const manifest = {
    id,
    backedUpAt: new Date().toISOString(),
    originalDir: dir.dir,
    originalProjectSlug: dir.projectSlug,
    logFile: dir.logFile,
    membership,
    hadProjection: false,
  }

  // session dir (log + any sibling files)
  await copyDir(dir.dir, path.join(backupDir, 'session'))

  // projection cache
  const proj = projectionFile(home, id)
  if (await fileExists(proj)) {
    await fsp.copyFile(proj, path.join(backupDir, 'projection.json'))
    manifest.hadProjection = true
  }

  // the original session title, read from the projection cache so the backup
  // list can show it instead of a bare session id (the projection is copied
  // above, but reading it before the copy keeps this independent of it)
  try {
    const projection = await readProjection(home, id)
    const title =
      (typeof projection?.title === 'string' && projection.title.trim()) ||
      (typeof projection?.titleSnapshot === 'string' && projection.titleSnapshot.trim()) ||
      (typeof projection?.titleSnapshot?.title === 'string' && projection.titleSnapshot.title.trim()) ||
      ''
    if (title) manifest.title = title
  } catch {}

  await writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest)
  return { id, backupDir, manifest }
}

/** Move a session's files to a backup, removing it from the workspace list. */
export async function deleteSession(home, sessionId) {
  const { id, backupDir } = await backupSession(home, sessionId)
  const dirs = await scanSessionDirs(home)
  const dir = dirs.find((d) => d.id === id || d.header?.id === id)
  if (!dir) throw new Error(`session directory vanished: ${id}`)

  // remove from workspace.json membership first, so a partial failure cannot
  // leave the workspace pointing at files that no longer exist
  const ws = await readWorkspaceState(home)
  let changed = false
  for (const w of Object.values(ws.tables.workspaces || {})) {
    const before = (w.sessionIds || []).length
    w.sessionIds = (w.sessionIds || []).filter((s) => s !== id)
    if (w.sessionIds.length !== before) changed = true
  }
  ws.global.archivedSessionIds = (ws.global.archivedSessionIds || []).filter((s) => s !== id)
  ws.global.pinnedSessionIds = (ws.global.pinnedSessionIds || []).filter((s) => s !== id)
  if (changed) await writeWorkspaceState(home, ws)

  // now the files
  await fsp.rm(dir.dir, { recursive: true, force: true })
  const proj = projectionFile(home, id)
  if (await fileExists(proj)) await fsp.rm(proj, { force: true })

  return { id, backupDir, deleted: true }
}

/** Restore a backed-up session, putting its files back where they were. */
export async function restoreSession(home, backupName) {
  const root = backupRoot(home)
  const backupDir = path.isAbsolute(backupName) ? backupName : path.join(root, backupName)
  if (!(await fileExists(backupDir))) throw new Error(`backup not found: ${backupName}`)
  const manifestPath = path.join(backupDir, 'manifest.json')
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
  const id = manifest.id
  if (!isValidSessionId(id)) throw new Error(`invalid session id in manifest: ${id}`)

  const targetDir = manifest.originalDir
  if (await fileExists(targetDir)) {
    throw new Error(`restore target already exists (session may already be restored): ${targetDir}`)
  }
  await fsp.mkdir(path.dirname(targetDir), { recursive: true })
  await copyDir(path.join(backupDir, 'session'), targetDir)

  if (manifest.hadProjection) {
    const src = path.join(backupDir, 'projection.json')
    if (await fileExists(src)) {
      await fsp.mkdir(path.dirname(projectionFile(home, id)), { recursive: true })
      await fsp.copyFile(src, projectionFile(home, id))
    }
  }

  // re-register in workspace.json
  const ws = await readWorkspaceState(home)
  if (manifest.membership) {
    const w = ws.tables.workspaces[manifest.membership.workspaceId]
    if (w && !(w.sessionIds || []).includes(id)) {
      w.sessionIds = [id, ...(w.sessionIds || [])]
    }
  }
  await writeWorkspaceState(home, ws)

  return { id, restoredTo: targetDir }
}

/** List backups on disk with their manifest summary. */
export async function listBackups(home) {
  const root = backupRoot(home)
  let names = []
  try {
    names = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const n of names) {
    if (!n.isDirectory()) continue
    const dir = path.join(root, n.name)
    let manifest = null
    try {
      manifest = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8'))
    } catch {}
    if (manifest && !manifest.title) {
      // older manifests did not store the title; fall back to the projection
      // snapshot kept in the backup, then to the live projection cache
      manifest.title = await readBackupTitle(home, dir, manifest)
    }
    out.push({ backup: n.name, dir, manifest })
  }
  out.sort((a, b) => (b.manifest?.backedUpAt ?? '').localeCompare(a.manifest?.backedUpAt ?? ''))
  return out
}

function titleFromProjection(j) {
  if (!j) return ''
  const rows = j?.record?.rows || {}
  const val = (k) => rows[k]?.val ?? null
  const pick = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '')
  return pick(val('title')) || pick(val('titleSnapshot')) || pick(val('titleSnapshot')?.title) || ''
}

/** Resolve a backup's original title from its projection snapshot or the cache. */
async function readBackupTitle(home, backupDir, manifest) {
  const snapshot = path.join(backupDir, 'projection.json')
  if (await fileExists(snapshot)) {
    try {
      const title = titleFromProjection(JSON.parse(await fsp.readFile(snapshot, 'utf8')))
      if (title) return title
    } catch {}
  }
  const id = manifest?.id
  if (id) {
    try {
      const projection = await readProjection(home, id)
      const title =
        (typeof projection?.title === 'string' && projection.title.trim()) ||
        (typeof projection?.titleSnapshot === 'string' && projection.titleSnapshot.trim()) ||
        (typeof projection?.titleSnapshot?.title === 'string' && projection.titleSnapshot.title.trim()) ||
        ''
      if (title) return title
    } catch {}
  }
  return ''
}

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------

async function readBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > 2 * 1024 * 1024) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function registerRoute(ctx, home) {
  const route = {
    name: 'session-manager',
    kind: 'prefix',
    path: API_PREFIX,
    handler: async (req, res) => {
      try {
        const url = new URL(req.url, 'http://localhost')
        const sub = url.pathname.slice(API_PREFIX.length).replace(/^\//, '')
        if (req.method === 'GET' && sub === 'sessions') {
          const q = url.searchParams
          const all = await listSessions(home)
          const filter = q.get('filter')
          let items = all
          if (filter === 'archived') items = items.filter((s) => s.archived)
          else if (filter === 'active') items = items.filter((s) => !s.archived)
          const search = q.get('q')
          if (search) {
            const needle = search.toLowerCase()
            items = items.filter(
              (s) =>
                (s.title || '').toLowerCase().includes(needle) ||
                (s.cwd || '').toLowerCase().includes(needle) ||
                s.id.toLowerCase().includes(needle),
            )
          }
          return sendJson(res, 200, { sessions: items, total: all.length })
        }
        if (req.method === 'GET' && sub === 'backups') {
          return sendJson(res, 200, { backups: await listBackups(home) })
        }
        if (req.method === 'POST' && sub === 'delete') {
          const body = await readBody(req)
          if (!body.id) return sendJson(res, 400, { error: 'id is required' })
          if (isSessionLive(ctx, body.id)) {
            return sendJson(res, 409, {
              error: 'session is live (opened in DSH); close or switch away from it before deleting',
              code: 'SESSION_LIVE',
              sessionId: body.id,
            })
          }
          const result = await deleteSession(home, body.id)
          refreshAfter(ctx, 'delete', result.id)
          return sendJson(res, 200, result)
        }
        if (req.method === 'POST' && sub === 'backup') {
          const body = await readBody(req)
          if (!body.id) return sendJson(res, 400, { error: 'id is required' })
          return sendJson(res, 200, await backupSession(home, body.id))
        }
        if (req.method === 'POST' && sub === 'restore') {
          const body = await readBody(req)
          if (!body.backup) return sendJson(res, 400, { error: 'backup is required' })
          const result = await restoreSession(home, body.backup)
          refreshAfter(ctx, 'restore', result.id)
          return sendJson(res, 200, result)
        }
        return sendJson(res, 404, { error: 'unknown session-manager route' })
      } catch (err) {
        return sendJson(res, 500, { error: String(err?.message ?? err) })
      }
    },
  }
  ctx.effect(() => ctx.webServer.register(route), 'session-manager: api route')
}

// ---------------------------------------------------------------------------
// agent tool
// ---------------------------------------------------------------------------

function registerTool(ctx, home) {
  ctx.tools.register({
    name: 'session_manager',
    description:
      'Manage DSH sessions: list, search, back up, delete (moves to a backup directory, never a hard delete) and restore them. ' +
      'Use to answer questions like "how many sessions do I have", "find the session about X", or "delete old sessions".',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search', 'backup', 'delete', 'restore', 'backups'],
          description: 'Operation to perform.',
        },
        id: { type: 'string', description: 'Session id (for backup/delete).' },
        backup: { type: 'string', description: 'Backup directory name (for restore).' },
        query: { type: 'string', description: 'Substring to match in title/path/id (for search).' },
        filter: {
          type: 'string',
          enum: ['all', 'active', 'archived'],
          description: 'Session filter (for list).',
        },
        limit: { type: 'number', description: 'Maximum sessions to return (for list/search).' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    timeoutMs: 60000,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: 'session_manager',
      kind: 'search',
      rawInput: args,
    }),
    async execute(args) {
      const action = args?.action
      if (action === 'list') {
        const sessions = await listSessions(home)
        const filtered = sessions.filter((s) =>
          args.filter === 'archived' ? s.archived : args.filter === 'active' ? !s.archived : true,
        )
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.floor(args.limit)) : 50
        return renderSessionList(filtered.slice(0, limit), filtered.length)
      }
      if (action === 'search') {
        const sessions = await listSessions(home)
        const needle = String(args.query ?? '').toLowerCase()
        const hits = sessions.filter(
          (s) =>
            (s.title || '').toLowerCase().includes(needle) ||
            (s.cwd || '').toLowerCase().includes(needle) ||
            s.id.toLowerCase().includes(needle),
        )
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.floor(args.limit)) : 50
        return renderSessionList(hits.slice(0, limit), hits.length)
      }
      if (action === 'backups') {
        const backups = await listBackups(home)
        return backups
          .map((b) => `${b.backup}\t${b.manifest?.id ?? ''}\t${b.manifest?.title ?? ''}\t${b.manifest?.backedUpAt ?? ''}`)
          .join('\n') || 'no backups'
      }
      if (action === 'backup') {
        if (!args.id) throw new Error('id is required for backup')
        const r = await backupSession(home, args.id)
        return `backed up ${r.id} -> ${r.backupDir}`
      }
      if (action === 'delete') {
        if (!args.id) throw new Error('id is required for delete')
        if (isSessionLive(ctx, args.id)) throw new SessionLiveError(args.id)
        const r = await deleteSession(home, args.id)
        refreshAfter(ctx, 'delete', r.id)
        return `deleted ${r.id} (backup kept at ${r.backupDir})`
      }
      if (action === 'restore') {
        if (!args.backup) throw new Error('backup is required for restore')
        const r = await restoreSession(home, args.backup)
        refreshAfter(ctx, 'restore', r.id)
        return `restored ${r.id} -> ${r.restoredTo}`
      }
      throw new Error(`unknown session_manager action: ${action}`)
    },
  })
}

/**
 * Tell the client session list that a session changed behind its back.
 *
 * The client keeps its own copy in `sessions.list`, fed by the host
 * `api-session` catalog, and nothing announces a disk-level change: the host
 * re-reads the corpus on every `list`, but the browser only pulls when told to.
 *
 * - delete: emit `api-session/removed` with the id, exactly the shape the
 *   session controller emits on `session/disposed`. The client drops the row
 *   immediately, in every connected browser.
 * - restore: there is no attached Session to summarize, and `api-session/added`
 *   expects a full summary object, so emitting a hand-built one would produce a
 *   half-empty row. The client's own `sessions.refresh()` pulls the
 *   authoritative list from the disk-backed host catalog instead.
 */
export function refreshAfter(ctx, kind, sessionId) {
  if (kind !== 'delete') return
  const args = ['api-session/removed', sessionId]
  try {
    if (typeof ctx?.emit === 'function') {
      ctx.emit(...args)
      return
    }
    ctx?.events?.dispatch?.('emit', args)
  } catch (err) {
    console.error(`[session-manager] api-session/removed emit skipped: ${err?.message ?? err}`)
  }
}

function renderSessionList(sessions, total) {
  if (sessions.length === 0) return `no sessions (of ${total} total)`
  const lines = sessions.map((s) => {
    const when = s.lastPromptAt ?? s.createdAt
    const date = when ? new Date(when).toISOString().slice(0, 16).replace('T', ' ') : '?'
    const title = s.title || '(untitled)'
    const flags = [s.archived ? 'archived' : '', s.pinned ? 'pinned' : ''].filter(Boolean).join(',')
    return `${s.id}\t${date}\t${title}\t${s.cwd ?? ''}${flags ? '\t[' + flags + ']' : ''}`
  })
  return `showing ${sessions.length} of ${total}\n` + lines.join('\n')
}

// ---------------------------------------------------------------------------
// entry
// ---------------------------------------------------------------------------

export function apply(ctx, config = {}) {
  const home = resolveHome(config.home)
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope) => {
      try {
        registerRoute(scope, home)
      } catch (err) {
        console.error(`[session-manager] api route skipped: ${err?.message ?? err}`)
      }
    })
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], (scope) => {
      try {
        registerTool(scope, home)
      } catch (err) {
        console.error(`[session-manager] tool skipped: ${err?.message ?? err}`)
      }
    })
  }
  ctx.logger?.info?.(`session-manager ready (home: ${home})`)
}
