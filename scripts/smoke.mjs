import { listSessions, listBackups, resolveHome } from '../index.js'

const home = resolveHome()
const sessions = await listSessions(home)
console.log('home:', home)
console.log('total:', sessions.length)
console.log('with title:', sessions.filter((s) => s.title).length)
console.log('archived:', sessions.filter((s) => s.archived).length)
console.log('sample:', JSON.stringify(sessions.slice(0, 3), null, 2))
console.log('backups:', (await listBackups(home)).length)
