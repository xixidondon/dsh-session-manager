import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { backupSession, deleteSession, restoreSession, listSessions, listBackups } from '../index.js'

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sm-test-'))
console.log('tmp:', tmp)
const src = path.join(tmp, 'sessions', 'projA', 'session-abc')
await fsp.mkdir(src, { recursive: true })
await fsp.writeFile(path.join(src, 'session.v4.jsonl.zstd'), 'dummy')
const projDir = path.join(tmp, 'storages', 'session_projcache', 'sessions')
await fsp.mkdir(projDir, { recursive: true })
await fsp.writeFile(path.join(projDir, 'abc.json'), JSON.stringify({ record: { rows: { title: { val: 'hello' } } } }))
const ws = { global: { archivedSessionIds: [], pinnedSessionIds: [] }, tables: { workspaces: { w1: { path: 'D:\\x', title: 'x', sessionIds: ['session-abc'] } } } }
await fsp.mkdir(path.join(tmp, 'storages'), { recursive: true })
await fsp.writeFile(path.join(tmp, 'storages', 'workspace.json'), JSON.stringify(ws))

const r = await backupSession(tmp, 'session-abc')
console.log('backup ok:', r.backupDir, fs.existsSync(path.join(r.backupDir, 'manifest.json')))
console.log('session copy:', fs.existsSync(path.join(r.backupDir, 'session', 'session.v4.jsonl.zstd')))
console.log('projection copy:', fs.existsSync(path.join(r.backupDir, 'projection.json')))
const d = await deleteSession(tmp, 'session-abc')
console.log('deleted:', d.deleted, 'dir gone:', !fs.existsSync(src))
const ws2 = JSON.parse(await fsp.readFile(path.join(tmp, 'storages', 'workspace.json'), 'utf8'))
console.log('ws membership after delete:', ws2.tables.workspaces.w1.sessionIds)
const restored = await restoreSession(tmp, path.basename(r.backupDir))
console.log('restored:', restored.id, 'dir back:', fs.existsSync(src), 'proj back:', fs.existsSync(path.join(projDir, 'abc.json')))
const ws3 = JSON.parse(await fsp.readFile(path.join(tmp, 'storages', 'workspace.json'), 'utf8'))
console.log('ws membership after restore:', ws3.tables.workspaces.w1.sessionIds)
console.log('backups listed:', (await listBackups(tmp)).length)
const list = await listSessions(tmp)
console.log('list after restore:', list.length, list[0]?.title)
await fsp.rm(tmp, { recursive: true, force: true })
console.log('DONE')
