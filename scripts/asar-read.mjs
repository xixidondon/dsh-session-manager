// Read files out of a DSH app.asar without extracting the whole archive.
// Usage:
//   node asar-read.mjs list <substring>
//   node asar-read.mjs cat <path-in-asar>
import fs from 'node:fs'

const ASAR = 'D:\\DeepSeek Harness\\resources\\app.asar'

function header(buf) {
  // asar: uint32@0 = 4, uint32@4 = header pickle size (incl. padding),
  // uint32@8 = header pickle payload size, uint32@12 = json length,
  // json starts at 16; file data starts at 8 + headerPickleSize.
  const headerPickle = buf.readUInt32LE(4)
  const jsonLen = buf.readUInt32LE(12)
  const json = buf.toString('utf8', 16, 16 + jsonLen)
  const base = 8 + headerPickle
  return { tree: JSON.parse(json), base }
}

function walk(tree, prefix, out) {
  for (const [name, node] of Object.entries(tree.files || {})) {
    const p = prefix ? prefix + '/' + name : name
    if (node.files) walk(node, p, out)
    else out.push({ path: p, size: node.size, offset: node.offset, unpacked: node.unpacked })
  }
}

function readFile(buf, base, node) {
  if (node.unpacked) throw new Error('unpacked file: read from app.asar.unpacked')
  const off = base + Number(node.offset)
  return buf.subarray(off, off + node.size)
}

const [cmd, arg] = process.argv.slice(2)
const buf = fs.readFileSync(ASAR)
const { tree, base } = header(buf)

if (cmd === 'list') {
  const out = []
  walk(tree, '', out)
  const needle = (arg || '').toLowerCase()
  for (const f of out) if (f.path.toLowerCase().includes(needle)) console.log(f.size + '\t' + f.path)
} else if (cmd === 'cat') {
  const node = lookup(tree, arg)
  if (!node) { console.error('not found: ' + arg); process.exit(2) }
  process.stdout.write(readFile(buf, base, node))
} else {
  console.error('usage: asar-read.mjs list <substring> | cat <path-in-asar>')
  process.exit(2)
}

function lookup(tree, p) {
  let cur = tree
  for (const part of p.split('/')) {
    if (!cur.files) return null
    cur = cur.files[part]
    if (!cur) return null
  }
  return cur.files ? null : cur
}
