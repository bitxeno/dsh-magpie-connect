import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

import {
  applySkillsArchive,
  cksumLine,
  parsePulledMarker,
  parseSkillsArchive,
  posixCksum,
  resolveSkillDirs,
  skillDirSource,
  sumSkillDirectory,
  syncMagpieSkills,
} from '../src/skills-sync.ts'
import { buildSkillsArchive } from './skills-archive-fixture.ts'

const tempDir = (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix))

function fetchArchive(archive: Uint8Array, headers: Record<string, string> = {}, status = 200): typeof fetch {
  return (async () => new Response(new Uint8Array(archive), { status, headers })) as unknown as typeof fetch
}

test('POSIX cksum and skill folder sum match pull.sh reference output', async () => {
  assert.deepEqual(posixCksum(Buffer.from('hello\n')), { crc: 3015617425, length: 6 })
  assert.equal(cksumLine(Buffer.from('hello\n')), '3015617425 6')

  const dir = await tempDir('magpie-sum-')
  await mkdir(join(dir, 'sub'))
  await writeFile(join(dir, 'a.txt'), 'hello\n')
  await writeFile(join(dir, 'sub', 'b.txt'), 'world')
  // pull.sh excludes the marker from the sum.
  await writeFile(join(dir, '.magpie-pulled'), 'from=http://x\nsum=1 1\n')
  // Reference from: (cd dir && find . -type f ! -name .magpie-pulled -exec cksum {} + | LC_ALL=C sort | cksum)
  assert.equal(await sumSkillDirectory(dir), '550034914 45')
  // find -type f does not follow links, so a symlink to a file is not summed.
  await symlink(join(dir, 'a.txt'), join(dir, 'link.txt'))
  assert.equal(await sumSkillDirectory(dir), '550034914 45')
})

test('resolveSkillDirs supports dsh/agents modes, cross-platform homes, and MAGPIE_SKILLS_DIRS override', () => {
  const custom = resolveSkillDirs({
    env: { MAGPIE_SKILLS_DIRS: ['/tmp/one', '/tmp/two'].join(delimiter) },
  })
  assert.deepEqual(custom, [resolve('/tmp/one'), resolve('/tmp/two')])
  assert.equal(skillDirSource({ MAGPIE_SKILLS_DIRS: '/tmp/one' }), 'env')
  assert.equal(skillDirSource({}), 'setting')

  const defaults = resolveSkillDirs({ env: { DSH_HOME: '/tmp/dsh-home' } })
  assert.deepEqual(defaults, [join(resolve('/tmp/dsh-home'), 'skills')])
  // Blank override falls back to the DSH directory instead of resolving to cwd.
  assert.deepEqual(resolveSkillDirs({ env: { DSH_HOME: '/tmp/dsh-home', MAGPIE_SKILLS_DIRS: '  ' } }), defaults)

  // Global agents mode follows DSH's own agentsHome: $DSH_AGENTS_HOME > ~/.agents.
  assert.deepEqual(
    resolveSkillDirs({ mode: 'agents', env: { DSH_AGENTS_HOME: '/tmp/agents-home' } }),
    [join(resolve('/tmp/agents-home'), 'skills')],
  )
  assert.deepEqual(
    resolveSkillDirs({ mode: 'agents', env: { DSH_AGENTS_HOME: '~/custom-agents' } }),
    [join(homedir(), 'custom-agents', 'skills')],
  )
  // With neither env set, join(homedir(), '.agents') yields the platform home
  // on macOS/Linux/Windows (os.homedir() handles each platform).
  assert.deepEqual(resolveSkillDirs({ mode: 'agents', env: {} }), [join(homedir(), '.agents', 'skills')])

  // MAGPIE_SKILLS_DIRS still wins over the saved mode.
  assert.deepEqual(
    resolveSkillDirs({
      mode: 'agents',
      env: { DSH_AGENTS_HOME: '/tmp/agents-home', MAGPIE_SKILLS_DIRS: '/tmp/override' },
    }),
    [resolve('/tmp/override')],
  )
})

test('parseSkillsArchive reads the list, files, modes and PAX paths, and rejects bad archives', () => {
  const archive = buildSkillsArchive(
    {
      alpha: {
        files: {
          'SKILL.md': '# Alpha\n',
          'scripts/run.sh': { data: '#!/bin/sh\n', mode: 0o755 },
        },
      },
    },
    {
      list: ['alpha', 'too-big'],
      includeMarkerFile: true,
      paxPath: { name: 'ignored', path: 'alpha/notes/pax.md', data: 'from pax\n' },
    },
  )
  const parsed = parseSkillsArchive(archive)
  assert.deepEqual(parsed.list, ['alpha', 'too-big'])
  assert.deepEqual([...parsed.skills.keys()], ['alpha'])
  const files = parsed.skills.get('alpha')?.files
  assert.ok(files !== undefined)
  assert.equal(files.get('SKILL.md')?.data.toString('utf8'), '# Alpha\n')
  assert.equal(files.get('scripts/run.sh')?.mode, 0o755)
  assert.equal(files.get('SKILL.md')?.mode, 0o644)
  // Magpie excludes the marker and the parser ignores one if it slips in.
  assert.equal(files.has('.magpie-pulled'), false)
  // PAX path overrides the ustar name.
  assert.equal(files.get('notes/pax.md')?.data.toString('utf8'), 'from pax\n')

  assert.throws(
    () => parseSkillsArchive(buildSkillsArchive({ alpha: { files: { 'SKILL.md': 'x' } } }, { omitList: true })),
    /sent no list of its skills/,
  )
  assert.throws(
    () => parseSkillsArchive(buildSkillsArchive({ '../evil': { files: { 'SKILL.md': 'x' } } })),
    /unsafe path/,
  )
  assert.throws(() => parseSkillsArchive(Buffer.from('not gzip')), /not valid gzip/)
})

test('syncMagpieSkills downloads with the saved key and writes pull.sh-compatible markers', async () => {
  const dir = await tempDir('magpie-skills-pull-')
  const archive = buildSkillsArchive({
    alpha: {
      files: {
        'SKILL.md': '# Alpha\n',
        'bin/run.sh': { data: '#!/bin/sh\necho hi\n', mode: 0o755 },
      },
    },
    beta: { files: { 'SKILL.md': '# Beta\n' } },
  })
  let requested = ''
  let authorization: string | null = null
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requested = String(input)
    authorization = new Headers(init?.headers).get('authorization')
    return new Response(new Uint8Array(archive), {
      status: 200,
      headers: { 'content-type': 'application/gzip', 'x-magpie-skills-left': 'big-one' },
    })
  }) as unknown as typeof fetch

  const result = await syncMagpieSkills({
    baseUrl: 'http://api.lan/v1',
    apiKey: 'secret-key',
    dirs: [dir],
    fetchImpl,
  })
  assert.equal(requested, 'http://api.lan/v1/magpie/skills.tar.gz')
  assert.equal(authorization, 'Bearer secret-key')
  assert.equal(result.base, 'http://api.lan')
  assert.equal(result.total, 2)
  assert.deepEqual(result.tooBig, ['big-one'])
  assert.equal(result.pulled.length, 2)
  assert.deepEqual(result.kept, [])
  assert.equal(await readFile(join(dir, 'alpha', 'SKILL.md'), 'utf8'), '# Alpha\n')
  assert.equal(await readFile(join(dir, 'beta', 'SKILL.md'), 'utf8'), '# Beta\n')
  assert.notEqual((await stat(join(dir, 'alpha', 'bin', 'run.sh'))).mode & 0o111, 0)
  const marker = await readFile(join(dir, 'alpha', '.magpie-pulled'), 'utf8')
  assert.equal(marker, `from=http://api.lan\nsum=${await sumSkillDirectory(join(dir, 'alpha'))}\n`)
  assert.deepEqual(parsePulledMarker(marker), {
    from: 'http://api.lan',
    sum: await sumSkillDirectory(join(dir, 'alpha')),
  })

  // Nothing changed upstream: a second run writes nothing and counts no keeps.
  const second = await syncMagpieSkills({
    baseUrl: 'http://api.lan/v1',
    apiKey: 'secret-key',
    dirs: [dir],
    fetchImpl,
  })
  assert.equal(second.pulled.length, 0)
  assert.equal(second.removed.length, 0)
  assert.deepEqual(second.kept, [])
  assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith('.')), [])
})

test('sync updates unchanged pulled copies but skips locally edited ones and reports them', async () => {
  const dir = await tempDir('magpie-skills-update-')
  const v1 = buildSkillsArchive({
    alpha: { files: { 'SKILL.md': '# Alpha v1\n' } },
    beta: { files: { 'SKILL.md': '# Beta v1\n' } },
  })
  await syncMagpieSkills({ baseUrl: 'http://api.lan/v1', apiKey: 'k', dirs: [dir], fetchImpl: fetchArchive(v1) })

  await writeFile(join(dir, 'alpha', 'SKILL.md'), '# Alpha edited locally\n')

  const v2 = buildSkillsArchive({
    alpha: { files: { 'SKILL.md': '# Alpha v2\n' } },
    beta: { files: { 'SKILL.md': '# Beta v2\n' } },
    gamma: { files: { 'SKILL.md': '# Gamma new\n' } },
  })
  const result = await syncMagpieSkills({
    baseUrl: 'http://api.lan/v1',
    apiKey: 'k',
    dirs: [dir],
    fetchImpl: fetchArchive(v2),
  })
  assert.equal(await readFile(join(dir, 'alpha', 'SKILL.md'), 'utf8'), '# Alpha edited locally\n')
  assert.equal(await readFile(join(dir, 'beta', 'SKILL.md'), 'utf8'), '# Beta v2\n')
  assert.equal(await readFile(join(dir, 'gamma', 'SKILL.md'), 'utf8'), '# Gamma new\n')
  assert.deepEqual(result.pulled.sort(), [join(dir, 'beta'), join(dir, 'gamma')].sort())
  assert.deepEqual(result.kept, [{ name: 'alpha', dir, reason: 'modified' }])
  assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith('.')), [])
})

test('sync keeps user-owned, linked, other-gateway and locally edited gone skills, and removes clean gone ones', async () => {
  const dir = await tempDir('magpie-skills-rules-')
  const outside = await tempDir('magpie-skills-link-target-')
  const base = 'http://api.lan'

  // User's own folder, even when the Library now has a skill of the same name.
  await mkdir(join(dir, 'yours'))
  await writeFile(join(dir, 'yours', 'SKILL.md'), 'mine\n')
  // Pulled from another gateway: not this gateway's copy to touch.
  await mkdir(join(dir, 'other'))
  await writeFile(join(dir, 'other', 'SKILL.md'), 'other gateway\n')
  await writeFile(join(dir, 'other', '.magpie-pulled'), 'from=http://other.lan\nsum=whatever\n')
  // A link is never replaced.
  await writeFile(join(outside, 'SKILL.md'), 'linked target\n')
  await symlink(outside, join(dir, 'linked'))
  // Clean copy whose skill left the Library: removed.
  await mkdir(join(dir, 'gone'))
  await writeFile(join(dir, 'gone', 'SKILL.md'), 'gone\n')
  await writeFile(
    join(dir, 'gone', '.magpie-pulled'),
    `from=${base}\nsum=${await sumSkillDirectory(join(dir, 'gone'))}\n`,
  )
  // Edited copy whose skill left the Library: kept and reported.
  await mkdir(join(dir, 'gone-edited'))
  await writeFile(join(dir, 'gone-edited', 'SKILL.md'), 'original\n')
  await writeFile(
    join(dir, 'gone-edited', '.magpie-pulled'),
    `from=${base}\nsum=${await sumSkillDirectory(join(dir, 'gone-edited'))}\n`,
  )
  await writeFile(join(dir, 'gone-edited', 'SKILL.md'), 'edited here\n')
  // Listed but left out of this archive for size: must not be treated as gone.
  await mkdir(join(dir, 'listed-big'))
  await writeFile(join(dir, 'listed-big', 'SKILL.md'), 'big\n')
  await writeFile(
    join(dir, 'listed-big', '.magpie-pulled'),
    `from=${base}\nsum=${await sumSkillDirectory(join(dir, 'listed-big'))}\n`,
  )

  const archive = buildSkillsArchive(
    {
      yours: { files: { 'SKILL.md': 'upstream yours\n' } },
      other: { files: { 'SKILL.md': 'upstream other\n' } },
      linked: { files: { 'SKILL.md': 'upstream linked\n' } },
      fresh: { files: { 'SKILL.md': 'fresh\n' } },
    },
    { list: ['yours', 'other', 'linked', 'fresh', 'listed-big', 'too-big'] },
  )
  const result = await syncMagpieSkills({
    baseUrl: 'http://api.lan/v1',
    apiKey: 'k',
    dirs: [dir],
    fetchImpl: fetchArchive(archive),
  })

  assert.equal(await readFile(join(dir, 'yours', 'SKILL.md'), 'utf8'), 'mine\n')
  assert.equal(await readFile(join(dir, 'other', 'SKILL.md'), 'utf8'), 'other gateway\n')
  assert.equal(await readFile(join(outside, 'SKILL.md'), 'utf8'), 'linked target\n')
  assert.equal((await lstat(join(dir, 'linked'))).isSymbolicLink(), true)
  assert.equal(await readFile(join(dir, 'fresh', 'SKILL.md'), 'utf8'), 'fresh\n')
  assert.equal(await readFile(join(dir, 'gone-edited', 'SKILL.md'), 'utf8'), 'edited here\n')
  assert.equal(await readFile(join(dir, 'listed-big', 'SKILL.md'), 'utf8'), 'big\n')
  await assert.rejects(stat(join(dir, 'gone')), /ENOENT/)

  assert.deepEqual(result.pulled, [join(dir, 'fresh')])
  assert.deepEqual(result.removed, [join(dir, 'gone')])
  assert.deepEqual(result.kept, [
    { name: 'yours', dir, reason: 'yours' },
    { name: 'other', dir, reason: 'other-source', from: 'http://other.lan' },
    { name: 'linked', dir, reason: 'link' },
    { name: 'gone-edited', dir, reason: 'removed-modified' },
  ])
  // listed-big and too-big are both listed but absent from the archive.
  assert.deepEqual(result.tooBig.sort(), ['listed-big', 'too-big'])
  assert.equal(result.total, 6)
  assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith('.')), [])
})

test('a failed download or malformed archive leaves every existing skill untouched', async () => {
  const dir = await tempDir('magpie-skills-failure-')
  const v1 = buildSkillsArchive({ alpha: { files: { 'SKILL.md': '# Alpha v1\n' } } })
  await syncMagpieSkills({ baseUrl: 'http://api.lan/v1', apiKey: 'k', dirs: [dir], fetchImpl: fetchArchive(v1) })
  const markerBefore = await readFile(join(dir, 'alpha', '.magpie-pulled'), 'utf8')

  const assertUnchanged = async (): Promise<void> => {
    assert.equal(await readFile(join(dir, 'alpha', 'SKILL.md'), 'utf8'), '# Alpha v1\n')
    assert.equal(await readFile(join(dir, 'alpha', '.magpie-pulled'), 'utf8'), markerBefore)
    assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith('.')), [])
  }

  await assert.rejects(
    syncMagpieSkills({
      baseUrl: 'http://api.lan/v1',
      apiKey: 'k',
      dirs: [dir],
      fetchImpl: fetchArchive(
        Buffer.from(JSON.stringify({ error: { message: "magpie's skills are given only to another computer" } })),
        { 'content-type': 'application/json' },
        403,
      ),
    }),
    /HTTP 403.*skills are given only/,
  )
  await assertUnchanged()

  await assert.rejects(
    syncMagpieSkills({ baseUrl: 'http://api.lan/v1', apiKey: 'k', dirs: [dir], fetchImpl: fetchArchive(Buffer.from('not gzip')) }),
    /not valid gzip/,
  )
  await assertUnchanged()

  await assert.rejects(
    syncMagpieSkills({
      baseUrl: 'http://api.lan/v1',
      apiKey: 'k',
      dirs: [dir],
      fetchImpl: fetchArchive(buildSkillsArchive({ alpha: { files: { 'SKILL.md': 'v2\n' } } }, { omitList: true })),
    }),
    /sent no list of its skills/,
  )
  await assertUnchanged()

  await assert.rejects(
    syncMagpieSkills({
      baseUrl: 'http://api.lan/v1',
      apiKey: 'k',
      dirs: [dir],
      fetchImpl: fetchArchive(buildSkillsArchive({ '../evil': { files: { 'SKILL.md': 'x' } } })),
    }),
    /unsafe path/,
  )
  await assertUnchanged()

  const networkFailure = (async () => {
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  await assert.rejects(
    syncMagpieSkills({ baseUrl: 'http://api.lan/v1', apiKey: 'k', dirs: [dir], fetchImpl: networkFailure }),
    /couldn't reach http:\/\/api\.lan/,
  )
  await assertUnchanged()
})

test('applySkillsArchive handles an empty skill folder from the archive', async () => {
  const dir = await tempDir('magpie-skills-empty-')
  const archive = buildSkillsArchive({ empty: { files: {} } })
  const parsed = parseSkillsArchive(archive)
  const result = await applySkillsArchive({
    base: 'http://api.lan',
    dirs: [dir],
    list: parsed.list,
    skills: parsed.skills,
  })
  assert.deepEqual(result.pulled, [join(dir, 'empty')])
  assert.deepEqual(await readdir(join(dir, 'empty')), ['.magpie-pulled'])
})
