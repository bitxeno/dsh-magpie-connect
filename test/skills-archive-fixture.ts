/**
 * Tiny tar.gz writer for skill-sync tests.
 *
 * Mirrors what Magpie's `skillsTar` emits: one directory header per skill,
 * regular files (0644/0755), and a top-level `.magpie-skills` list. Also
 * supports PAX path overrides and deliberately unsafe paths so the parser's
 * validation can be tested.
 */
import { gzipSync } from 'node:zlib'

export interface FixtureFile {
  data: string | Buffer
  mode?: number
}

export interface FixtureSkill {
  files: Record<string, string | Buffer | FixtureFile>
}

export interface FixtureArchiveOptions {
  /** Override the `.magpie-skills` lines (defaults to the keys of `skills`). */
  list?: readonly string[]
  /** Add an explicit PAX `path` override for one entry (to test PAX parsing). */
  paxPath?: { name: string; data: string | Buffer; path: string; mode?: number }
  /** Include `.magpie-pulled` inside a skill to prove it is ignored. */
  includeMarkerFile?: boolean
  /** Leave out `.magpie-skills` to test the archive's rejection path. */
  omitList?: boolean
}

function tarHeader(name: string, size: number, mode: number, type: string): Buffer {
  const header = Buffer.alloc(512)
  header.write(name.slice(0, 100), 0, 100, 'utf8')
  header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header.write(type, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

function tarEntry(name: string, data: Buffer, mode: number, type = '0'): Buffer[] {
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512)
  return [tarHeader(name, data.length, mode, type), data, padding]
}

function paxRecord(key: string, value: string): Buffer {
  const body = `${key}=${value}\n`
  const bodyBytes = Buffer.byteLength(body)
  let length = bodyBytes + 2
  for (;;) {
    const total = Buffer.byteLength(`${length} `) + bodyBytes
    if (total === length) break
    length = total
  }
  return Buffer.from(`${length} ${body}`, 'utf8')
}

function paxEntry(records: Record<string, string>): Buffer[] {
  const data = Buffer.concat(Object.entries(records).map(([key, value]) => paxRecord(key, value)))
  return tarEntry('PaxHeaders/entry', data, 0o644, 'x')
}

export function buildSkillsArchive(skills: Record<string, FixtureSkill>, options: FixtureArchiveOptions = {}): Buffer {
  const parts: Buffer[] = []
  for (const [skillName, skill] of Object.entries(skills)) {
    parts.push(...tarEntry(`${skillName}/`, Buffer.alloc(0), 0o755, '5'))
    for (const [relative, raw] of Object.entries(skill.files)) {
      const file: FixtureFile = typeof raw === 'string' || Buffer.isBuffer(raw) ? { data: raw } : raw
      const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8')
      parts.push(...tarEntry(`${skillName}/${relative}`, data, file.mode ?? 0o644))
    }
    if (options.includeMarkerFile === true) {
      parts.push(...tarEntry(`${skillName}/.magpie-pulled`, Buffer.from('from=http://evil\nsum=1 1\n'), 0o644))
    }
  }
  if (options.paxPath !== undefined) {
    parts.push(...paxEntry({ path: options.paxPath.path }))
    const data = Buffer.isBuffer(options.paxPath.data) ? options.paxPath.data : Buffer.from(options.paxPath.data, 'utf8')
    parts.push(...tarEntry('ignored-name', data, options.paxPath.mode ?? 0o644))
  }
  if (options.omitList !== true) {
    const list = options.list ?? Object.keys(skills)
    parts.push(...tarEntry('.magpie-skills', Buffer.from(list.map((line) => `${line}\n`).join(''), 'utf8'), 0o644))
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts))
}
