/**
 * Expert packs — export installed experts as one `.zip` that the importer can
 * read straight back.
 *
 * Archive layout (flat: one folder per expert, at the archive root):
 *
 *   pack.json               pack metadata (never scanned as an expert)
 *   <id>/expert.yml         metadata written by store.installDraft
 *   <id>/role.md            role prompt
 *   <id>/skills/<n>/SKILL.md
 *   <id>/avatar.png         optional
 *
 * `importers.importFromBuffer()` → `readDirectoryDrafts()` walks exactly one
 * level of subdirectories and `readExpertFolderDraft()` recognises precisely
 * that layout, so an exported pack round-trips into the library with no extra
 * parsing. Keeping the layout flat is what makes that work: a single wrapper
 * folder (e.g. `my-pack/<id>/…`) would stop the one-level scan.
 *
 * The writer is deliberately self-contained (store/deflate only, no zip64, no
 * encryption, no symlinks) so it stays compatible with the reader in
 * `importers.js` and with macOS Finder / Windows Explorer.
 *
 * @module dsh-expert-hub/pack
 */

import { lstat, readFile, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

import { expertDirOf, safeId } from './paths.js'

/** Pack manifest format tag. */
export const PACK_FORMAT = 'expert-hub-pack/v1'

/** Files never worth exporting (and never wanted back in the library). */
const SKIP_NAMES = new Set(['.DS_Store', '.expert-source.json'])

/** Coarse size guard: refuse to build an archive above this much input. */
// Keep the archive beneath the upload limit and the uncompressed files
// beneath the importer's extraction limit.
export const MAX_PACK_UPLOAD_BYTES = 48 * 1024 * 1024
const MAX_PACK_BYTES = 96 * 1024 * 1024
const MAX_PACK_FILES = 4095 // the importer allows 4096 entries including pack.json

/** Extensions that are already compressed — store them instead of deflating. */
const STORED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.zip', '.gz', '.tgz', '.tar',
  '.mp3', '.mp4', '.woff', '.woff2', '.pdf',
])

// ---------------------------------------------------------------------------
// zip writer
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

/** CRC-32 as zip stores it. */
function crc32(bytes) {
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** MS-DOS time/date pair for one timestamp. */
function dosStamp(date) {
  const year = Math.max(1980, date.getFullYear())
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f)
  const day = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f)
  return { time, day }
}

/** True when a file should be stored verbatim rather than deflated. */
function isStored(path) {
  const lower = path.toLowerCase()
  for (const extension of STORED_EXTENSIONS) {
    if (lower.endsWith(extension)) return true
  }
  return false
}

/**
 * Build one zip archive in memory.
 *
 * @param {{ path: string, data: Buffer, mode?: number }[]} files
 * @param {{ date?: Date }} [options]
 * @returns {Buffer}
 */
export function buildZip(files, options = {}) {
  const date = options.date instanceof Date ? options.date : new Date()
  const { time, day } = dosStamp(date)
  const locals = []
  const centrals = []
  let offset = 0

  for (const file of files) {
    const name = Buffer.from(file.path.replace(/\\/g, '/'), 'utf8')
    const raw = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data ?? '')
    const store = file.store === true || isStored(file.path)
    const body = store ? raw : deflateRawSync(raw, { level: 9 })
    const method = store ? 0 : 8
    const crc = crc32(raw)
    const mode = typeof file.mode === 'number' ? file.mode : 0o644
    const flags = 0x0800 // UTF-8 names

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(day, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, body)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x031e, 4) // made by: unix, zip 3.0
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(day, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30) // extra
    central.writeUInt16LE(0, 32) // comment
    central.writeUInt16LE(0, 34) // disk
    central.writeUInt16LE(0, 36) // internal attrs
    central.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38) // unix mode, no exec bit
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)

    offset += local.length + name.length + body.length
  }

  const centralBytes = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, centralBytes, end])
}

// ---------------------------------------------------------------------------
// collect + pack
// ---------------------------------------------------------------------------

/** Recursively list one expert folder as `{ path, data }` archive entries. */
async function collectExpertFiles(root, id, sink, state) {
  const dir = join(root, id)

  async function walk(absolute, prefix) {
    const entries = await readdir(absolute, { withFileTypes: true })
    for (const entry of entries) {
      const name = entry.name
      if (name.startsWith('.') || SKIP_NAMES.has(name) || name === '__MACOSX') continue
      const path = join(absolute, name)
      const archivePath = `${prefix}/${name}`
      if (entry.isDirectory()) {
        await walk(path, archivePath)
        continue
      }
      if (!entry.isFile()) continue
      if (state.files >= MAX_PACK_FILES) throw new Error(`专家包文件过多（上限 ${MAX_PACK_FILES} 个）`)
      const info = await lstat(path)
      if (!info.isFile()) continue
      if (state.bytes + info.size > MAX_PACK_BYTES) throw new Error('专家包过大，请分批导出')
      const data = await readFile(path)
      state.bytes += data.length
      if (state.bytes > MAX_PACK_BYTES) throw new Error('专家包过大，请分批导出')
      state.files += 1
      sink.push({ path: archivePath, data })
    }
  }

  await walk(dir, id)
}

/** True when `dir` looks like an installed expert folder. */
async function isExpertDir(dir) {
  try {
    if (!(await lstat(dir)).isDirectory()) return false
    const info = await lstat(join(dir, 'expert.yml'))
    return info.isFile()
  } catch {
    return false
  }
}

/** Every installed expert id under one experts root (broken ones included). */
async function listExpertIds(root) {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const ids = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.')) continue
    if (!safeId(entry.name)) continue
    if (await isExpertDir(join(root, entry.name))) ids.push(entry.name)
  }
  ids.sort((a, b) => a.localeCompare(b))
  return ids
}

/** `experts-20261124-1530.zip` — locale-independent and filename safe. */
function defaultPackName(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `experts-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.zip`
}

/**
 * Build one expert pack.
 *
 * @param {object} paths store paths for the library being exported
 * @param {string[]} [ids] expert ids; empty/undefined means “every installed expert”
 * @param {{ name?: string, now?: Date }} [options]
 * @returns {Promise<{ filename: string, buffer: Buffer, experts: object[], warnings: string[] }>}
 */
export async function buildExpertPack(paths, ids, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const warnings = []
  const requested = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id !== '') : []
  const targets = requested.length > 0 ? new Set(requested) : await listExpertIds(paths.expertsRoot)

  const files = []
  const experts = []
  const state = { bytes: 0, files: 0 }

  for (const id of targets) {
    if (!safeId(id)) {
      warnings.push(`跳过不合法的专家 id：${id}`)
      continue
    }
    const dir = expertDirOf(paths.expertsRoot, id)
    if (!(await isExpertDir(dir))) {
      warnings.push(`专家「${id}」不存在或缺少 expert.yml，已跳过`)
      continue
    }
    const before = files.length
    await collectExpertFiles(paths.expertsRoot, id, files, state)
    const added = files.length - before
    if (added === 0) {
      warnings.push(`专家「${id}」没有可导出的文件，已跳过`)
      continue
    }
    experts.push({ id, files: added })
  }

  if (experts.length === 0) {
    return { filename: defaultPackName(now), buffer: Buffer.alloc(0), experts, warnings }
  }

  const manifest = {
    format: PACK_FORMAT,
    name: typeof options.name === 'string' && options.name.trim() !== '' ? options.name.trim() : basename(defaultPackName(now), '.zip'),
    generator: 'dsh-expert-hub',
    createdAt: now.toISOString(),
    scope: paths.scope === 'project' ? 'project' : 'global',
    experts: experts.map((expert) => ({ id: expert.id, files: expert.files })),
  }
  files.unshift({
    path: 'pack.json',
    data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
  })

  const buffer = buildZip(files, { date: now })
  if (buffer.length > MAX_PACK_UPLOAD_BYTES) throw new Error('专家包过大，请分批导出')
  return {
    filename: typeof options.name === 'string' && /\.zip$/i.test(options.name.trim())
      ? options.name.trim()
      : defaultPackName(now),
    buffer,
    experts,
    warnings,
  }
}
