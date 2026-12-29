/**
 * Magpie Library skill sync for DSH.
 *
 * Magpie serves its Library's skills as a `.tar.gz` (`/v1/magpie/skills.tar.gz`)
 * and documents a POSIX `pull.sh` that writes them into agents' skill folders.
 * This module performs the same pull in pure Node so the settings page can run
 * it without a shell, and without breaking Windows:
 *
 * - only a folder carrying `.magpie-pulled` from the *same* gateway and still
 *   summing to its recorded `sum` is replaced or removed;
 * - a folder the user installed, a symlink, a folder from another gateway, and
 *   a pulled folder edited locally are kept and reported;
 * - the whole archive is downloaded and validated before any disk write, and
 *   each replacement is staged beside the target and swapped in atomically.
 *
 * The `sum` must stay byte-for-byte compatible with `pull.sh`, so a skill
 * pulled by the script is recognised here (and vice versa). `pull.sh` computes
 * it as:
 *
 *   (cd "$1" && find . -type f ! -name .magpie-pulled -exec cksum {} + | LC_ALL=C sort | cksum)
 *
 * That is: POSIX `cksum` for every regular file, lines sorted bytewise, then
 * POSIX `cksum` over the concatenated lines. {@link sumSkillDirectory}
 * implements exactly that without spawning `cksum`, `find`, `sort` or a shell.
 */

import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'

import { resolveAgentsHome, resolveDshHome } from './homeDir.ts'
import { normalizeBaseUrl, normalizeSkillsDirMode, type SkillsDirMode } from './settings.ts'
import { deriveGatewayBase } from './trace.ts'

/** Where Magpie gives the Library's skills as one `.tar.gz`. */
export const SKILLS_ARCHIVE_PATH = '/v1/magpie/skills.tar.gz'
/** Marker written beside each pulled skill's files. */
export const SKILLS_PULLED_MARK = '.magpie-pulled'
/** Archive member naming every skill the Library offers (including too-big ones). */
export const SKILLS_LIST_FILE = '.magpie-skills'

/** How long one archive download may take before giving up. */
export const SKILLS_SYNC_TIMEOUT_MS = 55_000

/** Gateway caps the archive's file bytes at 64 MiB; leave room for headers. */
const MAX_ARCHIVE_BYTES = 96 * 1024 * 1024
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024
const MAX_ARCHIVE_MEMBERS = 20_000

export type SkillsKeptReason = 'link' | 'yours' | 'other-source' | 'modified' | 'removed-modified'

/** One skill that was left untouched, with the reason the user should see. */
export interface SkillsKeptEntry {
  /** Skill folder name. */
  name: string
  /** Target directory holding the kept folder. */
  dir: string
  reason: SkillsKeptReason
  /** Source base recorded on the marker, for `other-source`. */
  from?: string
}

/** Result of one sync, shaped after pull.sh's own output. */
export interface SkillsSyncResult {
  /** Gateway base recorded in markers (`from=`). */
  base: string
  /** Directories the sync looked at. */
  dirs: string[]
  /** Absolute paths newly pulled or updated. */
  pulled: string[]
  /** Absolute paths removed because the Library no longer lists them. */
  removed: string[]
  /** Folders kept as they were (user-owned, local edits, links, another gateway). */
  kept: SkillsKeptEntry[]
  /** Skills the gateway listed but left out of the archive for size. */
  tooBig: string[]
  /** Number of skills the gateway's Library lists. */
  total: number
}

export interface SyncMagpieSkillsOptions {
  /** Effective gateway API root (e.g. `http://api.lan/v1`). */
  baseUrl: string
  /** Gateway key used for the archive request. */
  apiKey: string
  /** Override target folders; defaults to {@link resolveSkillDirs}. */
  dirs?: readonly string[]
  /** Directory mode used when `dirs` is omitted (`'dsh'` default). */
  dirMode?: SkillsDirMode
  /** Environment used for default directories (tests inject this). */
  env?: NodeJS.ProcessEnv
  /** Fetch implementation (tests inject a stub or real server). */
  fetchImpl?: typeof fetch
  /** Archive download timeout in milliseconds. */
  timeoutMs?: number
}

/** Options for {@link applySkillsArchive}. */
export interface ApplySkillsArchiveOptions {
  base: string
  dirs: readonly string[]
  list: readonly string[]
  skills: ReadonlyMap<string, ParsedSkill>
  tooBig?: readonly string[]
}

/** One regular file extracted from the archive. */
export interface ParsedSkillFile {
  data: Buffer
  mode: number
}

/** One skill folder extracted from the archive. */
export interface ParsedSkill {
  files: Map<string, ParsedSkillFile>
}

/** One parsed archive: the Library's skill list and the skill folders sent. */
export interface ParsedSkillsArchive {
  list: string[]
  skills: Map<string, ParsedSkill>
}

/* -------------------------------------------------------------------------- */
/* POSIX cksum                                                                */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let crc = index << 24
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000_0000) !== 0 ? ((crc << 1) ^ 0x04c1_1db7) : crc << 1
    }
    table[index] = crc >>> 0
  }
  return table
})()

/**
 * POSIX `cksum` of a byte sequence.
 *
 * The CRC uses the POSIX polynomial and initial value, then the length is
 * folded in least-significant byte first (as the standard specifies) and the
 * result is complemented. This is *not* zlib's CRC-32, which is why the table
 * is local rather than `zlib.crc32`.
 */
export function posixCksum(bytes: Uint8Array): { crc: number; length: number } {
  let crc = 0
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index] ?? 0
    crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ byte) & 0xff] ?? 0)) >>> 0
  }
  let length = bytes.length
  while (length > 0) {
    crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ (length % 256)) & 0xff] ?? 0)) >>> 0
    length = Math.floor(length / 256)
  }
  return { crc: (~crc) >>> 0, length: bytes.length }
}

/** One `cksum` output line (without filename) for a byte sequence. */
export function cksumLine(bytes: Uint8Array): string {
  const { crc, length } = posixCksum(bytes)
  return `${crc} ${length}`
}

/**
 * Compute pull.sh's `sum` for a skill folder: POSIX cksum of every regular
 * file (`.magpie-pulled` excluded), lines sorted bytewise, cksum of the lines.
 *
 * Symlinks are skipped, matching `find -type f` without `-L`.
 */
export async function sumSkillDirectory(dir: string): Promise<string> {
  const lines: string[] = []

  const walk = async (current: string, relative: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === SKILLS_PULLED_MARK) continue
      const absolute = join(current, entry.name)
      const rel = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(absolute, rel)
        continue
      }
      if (!entry.isFile()) continue
      const data = await readFile(absolute)
      const { crc, length } = posixCksum(data)
      lines.push(`${crc} ${length} ./${rel}\n`)
    }
  }

  await walk(dir, '')
  // LC_ALL=C sort: bytewise over the whole line, not locale collation.
  lines.sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')))
  return cksumLine(Buffer.from(lines.join(''), 'utf8'))
}

/* -------------------------------------------------------------------------- */
/* Target directories                                                         */
/* -------------------------------------------------------------------------- */

/** Inputs that select where synced skills are written. */
export interface SkillDirSelection {
  /** Symbolic directory mode; omitted reads as `'dsh'`. */
  mode?: SkillsDirMode
  /** Environment used to resolve homes and `MAGPIE_SKILLS_DIRS`. */
  env?: NodeJS.ProcessEnv
  // Future modes (such as an explicit custom directory) can add their own
  // field here without changing callers of resolveSkillDirs().
}

type SkillDirResolver = (selection: SkillDirSelection & { env: NodeJS.ProcessEnv }) => string

/**
 * One resolver per mode. Adding a future mode means adding it to
 * `SKILLS_DIR_MODES` (settings validation) and to this table — no changes to
 * sync, route or UI plumbing.
 */
const SKILL_DIR_RESOLVERS: Record<SkillsDirMode, SkillDirResolver> = {
  dsh: ({ env }) => join(resolveDshHome(undefined, env), 'skills'),
  agents: ({ env }) => join(resolveAgentsHome(undefined, env), 'skills'),
}

function configuredSkillDirs(env: NodeJS.ProcessEnv): string[] {
  const configured = env.MAGPIE_SKILLS_DIRS
  if (typeof configured === 'string' && configured.trim() !== '') {
    const out: string[] = []
    for (const part of configured.split(delimiter)) {
      if (part.trim() === '') continue
      const absolute = resolve(part)
      if (!out.includes(absolute)) out.push(absolute)
    }
    if (out.length > 0) return out
  }
  return []
}

/** Whether `MAGPIE_SKILLS_DIRS` currently overrides the saved directory mode. */
export function skillDirSource(env: NodeJS.ProcessEnv = process.env): 'env' | 'setting' {
  return configuredSkillDirs(env).length > 0 ? 'env' : 'setting'
}

/**
 * Resolve the folders one sync writes into.
 *
 * `MAGPIE_SKILLS_DIRS` wins when set, exactly as in pull.sh (folders joined by
 * the platform path delimiter: `:` on macOS/Linux, `;` on Windows). Otherwise
 * the selected mode decides:
 *
 * - `dsh` (default): `$DSH_HOME/skills` (`~/.dsh/skills` by default) — only DSH
 *   reads it.
 * - `agents`: the shared global skill folder, `<agentsHome>/skills` where
 *   agentsHome is `$DSH_AGENTS_HOME` or `~/.agents`. `os.homedir()` resolves to
 *   the platform's home (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`),
 *   so the same mode works on macOS, Linux and Windows.
 */
export function resolveSkillDirs(selection: SkillDirSelection = {}): string[] {
  const env = selection.env ?? process.env
  const configured = configuredSkillDirs(env)
  if (configured.length > 0) return configured
  const mode = selection.mode === undefined ? 'dsh' : normalizeSkillsDirMode(selection.mode)
  return [SKILL_DIR_RESOLVERS[mode]({ ...selection, env })]
}

/* -------------------------------------------------------------------------- */
/* Archive parsing                                                            */
/* -------------------------------------------------------------------------- */

function readCString(buffer: Buffer, start: number, length: number): string {
  const slice = buffer.subarray(start, start + length)
  const end = slice.indexOf(0)
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8')
}

function readTarNumber(buffer: Buffer, start: number, length: number): number {
  const field = buffer.subarray(start, start + length)
  // GNU base-256 extension: high bit set means big-endian binary length.
  if ((field[0] ?? 0) & 0x80) {
    let value = 0
    for (let index = 1; index < field.length; index += 1) value = value * 256 + (field[index] ?? 0)
    return value
  }
  const text = readCString(buffer, start, length).trim()
  if (text === '') return 0
  if (!/^[0-7]+$/.test(text)) throw new Error(`dsh-magpie-connect: invalid tar number: ${JSON.stringify(text)}`)
  return Number.parseInt(text, 8)
}

function parsePaxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>()
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const lengthText = data.subarray(offset, space).toString('ascii')
    if (!/^\d+$/.test(lengthText)) throw new Error('dsh-magpie-connect: invalid PAX record length')
    const length = Number.parseInt(lengthText, 10)
    if (length <= 0 || offset + length > data.length) throw new Error('dsh-magpie-connect: truncated PAX record')
    const record = data.subarray(space + 1, offset + length)
    // Record ends with "\n"; split at the first "=".
    const body = record.toString('utf8').replace(/\n$/, '')
    const equals = body.indexOf('=')
    if (equals > 0) records.set(body.slice(0, equals), body.slice(equals + 1))
    offset += length
  }
  return records
}

function assertSafeMemberPath(raw: string): string[] {
  if (raw === '' || raw.includes('\0') || raw.includes('\\')) {
    throw new Error(`dsh-magpie-connect: unsafe path in skills archive: ${JSON.stringify(raw)}`)
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new Error(`dsh-magpie-connect: absolute path in skills archive: ${JSON.stringify(raw)}`)
  }
  const withoutTrailing = raw.replace(/\/+$/, '')
  if (withoutTrailing === '') throw new Error('dsh-magpie-connect: empty path in skills archive')
  const segments = withoutTrailing.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new Error(`dsh-magpie-connect: unsafe path in skills archive: ${JSON.stringify(raw)}`)
    }
    // Characters no target filesystem accepts (and that would make Windows
    // treat one segment as a drive or device), plus trailing dots/spaces that
    // Windows silently strips and could collide with another entry.
    if (/[\x00-\x1f<>:"|?*]/.test(segment) || segment.endsWith('.') || segment.endsWith(' ')) {
      throw new Error(`dsh-magpie-connect: unsafe path in skills archive: ${JSON.stringify(raw)}`)
    }
  }
  return segments
}

/**
 * Parse Magpie's skills `.tar.gz` into memory.
 *
 * Only regular files and directories are materialised; links and other entry
 * types are ignored rather than created. Every path is validated so an entry
 * cannot escape its skill folder, and a missing `.magpie-skills` list rejects
 * the archive (pull.sh refuses it too: without the list a partial archive
 * would look like skills removed from the Library).
 */
export function parseSkillsArchive(archive: Uint8Array): ParsedSkillsArchive {
  let tar: Buffer
  try {
    tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES })
  } catch (error) {
    throw new Error(`dsh-magpie-connect: skills archive is not valid gzip: ${error instanceof Error ? error.message : String(error)}`)
  }

  const skills = new Map<string, ParsedSkill>()
  const listedDirs = new Set<string>()
  let listText: string | undefined
  let paxNext: Map<string, string> | undefined
  let paxGlobal: Map<string, string> | undefined
  let longName: string | undefined
  let members = 0
  let offset = 0

  const skillFor = (name: string): ParsedSkill => {
    let skill = skills.get(name)
    if (!skill) {
      skill = { files: new Map() }
      skills.set(name, skill)
    }
    return skill
  }

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    offset += 512
    // Two zero blocks mark the end; a single all-zero block is enough to stop.
    if (header.every((byte) => byte === 0)) break

    const magic = readCString(header, 257, 6)
    let name = readCString(header, 0, 100)
    const prefix = readCString(header, 345, 155)
    if (prefix !== '' && magic.startsWith('ustar')) name = `${prefix}/${name}`
    const modeRaw = readTarNumber(header, 100, 8)
    const sizeRaw = readTarNumber(header, 124, 12)
    const typeByte = header[156] ?? 0
    const type = typeByte === 0 ? '0' : String.fromCharCode(typeByte)

    const size = paxNext?.get('size') ?? paxGlobal?.get('size')
    const dataSize = size !== undefined ? Number.parseInt(size, 10) : sizeRaw
    if (!Number.isFinite(dataSize) || dataSize < 0) throw new Error('dsh-magpie-connect: invalid entry size in skills archive')
    const padded = Math.ceil(dataSize / 512) * 512
    if (offset + dataSize > tar.length) throw new Error('dsh-magpie-connect: truncated skills archive')
    const data = tar.subarray(offset, offset + dataSize)
    offset += padded

    if (type === 'x' || type === 'X') {
      paxNext = parsePaxRecords(data)
      continue
    }
    if (type === 'g') {
      paxGlobal = parsePaxRecords(data)
      continue
    }
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0+$/, '')
      continue
    }
    if (type === 'K') continue

    const effectiveName = paxNext?.get('path') ?? longName ?? name
    paxNext = undefined
    longName = undefined

    members += 1
    if (members > MAX_ARCHIVE_MEMBERS) throw new Error('dsh-magpie-connect: skills archive has too many entries')

    const segments = assertSafeMemberPath(effectiveName)
    if (type === '5') {
      // Directory entry: remember top-level skill folders even if empty.
      if (segments.length === 1 && !segments[0]!.startsWith('.')) listedDirs.add(segments[0]!)
      continue
    }
    if (type !== '0' && type !== '7') continue

    if (segments.length === 1 && segments[0] === SKILLS_LIST_FILE) {
      listText = data.toString('utf8')
      continue
    }
    const skillName = segments[0]!
    if (skillName.startsWith('.')) continue
    const rest = segments.slice(1)
    if (rest.length === 0) continue
    if (rest.some((segment) => segment === SKILLS_PULLED_MARK)) continue
    const skill = skillFor(skillName)
    const relative = rest.join('/')
    if (skill.files.has(relative)) throw new Error(`dsh-magpie-connect: duplicate entry ${JSON.stringify(effectiveName)} in skills archive`)
    const mode = (modeRaw & 0o111) !== 0 ? 0o755 : 0o644
    skill.files.set(relative, { data: Buffer.from(data), mode })
  }

  if (listText === undefined) {
    throw new Error('dsh-magpie-connect: Magpie sent no list of its skills; nothing was changed')
  }
  for (const name of listedDirs) skillFor(name)

  const list = listText
    .split(/\r?\n/)
    .filter((line) => line !== '')
  return { list, skills }
}

/* -------------------------------------------------------------------------- */
/* Marker and filesystem sync                                                 */
/* -------------------------------------------------------------------------- */

/** Parse the `from=` and `sum=` lines pull.sh writes to `.magpie-pulled`. */
export function parsePulledMarker(text: string): { from?: string; sum?: string } {
  let from: string | undefined
  let sum: string | undefined
  for (const line of text.split(/\r?\n/)) {
    if (from === undefined && line.startsWith('from=')) from = line.slice('from='.length)
    else if (sum === undefined && line.startsWith('sum=')) sum = line.slice('sum='.length)
  }
  return {
    ...(from !== undefined ? { from } : {}),
    ...(sum !== undefined ? { sum } : {}),
  }
}

/** Read `.magpie-pulled` of a folder, or `undefined` when it has none. */
async function readMarker(folder: string): Promise<{ from?: string; sum?: string } | undefined> {
  const markerPath = join(folder, SKILLS_PULLED_MARK)
  try {
    const info = await stat(markerPath)
    if (!info.isFile()) return undefined
    return parsePulledMarker(await readFile(markerPath, 'utf8'))
  } catch {
    return undefined
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await lstat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Write one staged skill folder from the archive, then return its sum. */
async function writeStagedSkill(parent: string, name: string, skill: ParsedSkill): Promise<{ staging: string; sum: string }> {
  const staging = await mkdtemp(join(parent, `.magpie-new-${name}-`))
  try {
    await chmod(staging, 0o755)
    for (const [relative, file] of skill.files) {
      const destination = join(staging, ...relative.split('/'))
      await mkdir(dirname(destination), { recursive: true, mode: 0o755 })
      await writeFile(destination, file.data, { mode: file.mode, flag: 'wx' })
      if ((file.mode & 0o111) !== 0) await chmod(destination, 0o755)
    }
    const sum = await sumSkillDirectory(staging)
    return { staging, sum }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** Swap a staged folder into place, rolling back the old one on failure. */
async function installStagedSkill(parent: string, name: string, staging: string, sum: string, base: string): Promise<string> {
  const target = join(parent, name)
  try {
    await writeFile(join(staging, SKILLS_PULLED_MARK), `from=${base}\nsum=${sum}\n`, { encoding: 'utf8', mode: 0o644 })
    const present = await exists(target)
    if (!present) {
      await rename(staging, target)
      return target
    }
    const backup = join(parent, `.magpie-old-${name}-${randomBytes(6).toString('hex')}`)
    await rename(target, backup)
    try {
      await rename(staging, target)
    } catch (error) {
      // Put the previous version back before surfacing the failure.
      await rename(backup, target).catch(() => {})
      throw error
    }
    await rm(backup, { recursive: true, force: true }).catch(() => {})
    return target
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/**
 * Apply a parsed archive to the target folders using pull.sh's rules.
 *
 * Exported separately from the network path so tests can drive every
 * keep/replace/remove branch without a server.
 */
export async function applySkillsArchive(options: ApplySkillsArchiveOptions): Promise<SkillsSyncResult> {
  const { base, dirs, list, skills } = options
  const result: SkillsSyncResult = {
    base,
    dirs: [...dirs],
    pulled: [],
    removed: [],
    kept: [],
    tooBig: [...(options.tooBig ?? [])],
    total: list.length,
  }
  const listed = new Set(list)

  for (const dir of dirs) {
    await mkdir(dir, { recursive: true, mode: 0o755 })
    for (const [name, skill] of skills) {
      const target = join(dir, name)
      let targetInfo
      let previousSum: string | undefined
      try {
        targetInfo = await lstat(target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        targetInfo = undefined
      }

      if (targetInfo !== undefined) {
        if (targetInfo.isSymbolicLink()) {
          result.kept.push({ name, dir, reason: 'link' })
          continue
        }
        if (!targetInfo.isDirectory()) {
          result.kept.push({ name, dir, reason: 'yours' })
          continue
        }
        const marker = await readMarker(target)
        if (marker === undefined) {
          result.kept.push({ name, dir, reason: 'yours' })
          continue
        }
        if (marker.from !== base) {
          result.kept.push({ name, dir, reason: 'other-source', ...(marker.from !== undefined ? { from: marker.from } : {}) })
          continue
        }
        let localSum: string
        try {
          localSum = await sumSkillDirectory(target)
        } catch {
          // Unreadable local copy cannot prove it is unchanged: keep it.
          result.kept.push({ name, dir, reason: 'modified' })
          continue
        }
        if (localSum !== marker.sum) {
          result.kept.push({ name, dir, reason: 'modified' })
          continue
        }
        previousSum = localSum
      }

      const { staging, sum } = await writeStagedSkill(dir, name, skill)
      if (previousSum === sum) {
        // Identical to what is already on disk: no write needed.
        await rm(staging, { recursive: true, force: true }).catch(() => {})
        continue
      }
      const pulledPath = await installStagedSkill(dir, name, staging, sum, base)
      result.pulled.push(pulledPath)
    }

    // Remove unchanged copies pulled from this gateway that the Library no
    // longer lists. A locally edited one is kept and reported; one from
    // another gateway is not ours to remove.
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (listed.has(entry.name)) continue
      const target = join(dir, entry.name)
      const info = await lstat(target).catch(() => undefined)
      if (info === undefined || !info.isDirectory() || info.isSymbolicLink()) continue
      const marker = await readMarker(target)
      if (marker === undefined || marker.from !== base) continue
      let localSum: string
      try {
        localSum = await sumSkillDirectory(target)
      } catch {
        result.kept.push({ name: entry.name, dir, reason: 'removed-modified' })
        continue
      }
      if (localSum !== marker.sum) {
        result.kept.push({ name: entry.name, dir, reason: 'removed-modified' })
        continue
      }
      await rm(target, { recursive: true, force: true })
      result.removed.push(target)
    }
  }

  // A listed skill absent from the archive was left out for size; make sure
  // the report names it even if the header was stripped by a proxy.
  for (const name of list) {
    if (!skills.has(name) && !result.tooBig.includes(name)) result.tooBig.push(name)
  }
  return result
}

/** Pull one Magpie error message out of the gateway's JSON error body. */
function extractGatewayMessage(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const error = parsed.error
    if (error && typeof error === 'object') {
      const message = (error as Record<string, unknown>).message
      if (typeof message === 'string' && message.trim() !== '') return message.trim()
    }
    if (typeof parsed.message === 'string' && parsed.message.trim() !== '') return parsed.message.trim()
  } catch {
    // not JSON: fall through to a short plain-text hint
  }
  const plain = trimmed.replace(/\s+/g, ' ').slice(0, 240)
  return plain === '' ? undefined : plain
}

/**
 * Download and apply Magpie's skills archive.
 *
 * The archive is fully downloaded, decompressed and validated before the first
 * filesystem mutation, so a network error, an HTTP error or a malformed archive
 * leaves every existing skill untouched.
 */
export async function syncMagpieSkills(options: SyncMagpieSkillsOptions): Promise<SkillsSyncResult> {
  const apiKey = options.apiKey.trim()
  if (apiKey === '') throw new Error('dsh-magpie-connect: configure the gateway API key before syncing skills')
  const base = deriveGatewayBase(normalizeBaseUrl(options.baseUrl))
  if (base === undefined || base === '') throw new Error('dsh-magpie-connect: gateway address is invalid')

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? SKILLS_SYNC_TIMEOUT_MS
  let response: Response
  try {
    response = await fetchImpl(`${base}${SKILLS_ARCHIVE_PATH}`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/gzip',
        'user-agent': 'dsh-magpie-connect-skills',
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`dsh-magpie-connect: couldn't reach ${base} (${reason}); nothing was changed`)
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    const why = extractGatewayMessage(body)
    throw new Error(`dsh-magpie-connect: ${base} answered HTTP ${response.status}${why !== undefined ? `: ${why}` : ''}; nothing was changed`)
  }
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_ARCHIVE_BYTES) {
    throw new Error('dsh-magpie-connect: skills archive is too large; nothing was changed')
  }
  const archive = new Uint8Array(await response.arrayBuffer())
  if (archive.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error('dsh-magpie-connect: skills archive is too large; nothing was changed')
  }

  const parsed = parseSkillsArchive(archive)
  const headerLeft = (response.headers.get('x-magpie-skills-left') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
  const dirs =
    options.dirs !== undefined
      ? [...options.dirs]
      : resolveSkillDirs({ ...(options.dirMode !== undefined ? { mode: options.dirMode } : {}), ...(options.env !== undefined ? { env: options.env } : {}) })
  return applySkillsArchive({
    base,
    dirs,
    list: parsed.list,
    skills: parsed.skills,
    tooBig: headerLeft,
  })
}
