import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SettingsStore,
  defaultSettingsPath,
  normalizeBaseUrl,
  migrateLegacySettings,
  normalizeEnabledModels,
  normalizePageSettings,
  normalizeSkillsDirMode,
  resolveEffectiveEndpoint,
  resolveEffectiveSearchSettings,
} from '../src/settings.ts'
import { ModelCatalog } from '../src/adapter/catalog.ts'

test('normalizeBaseUrl keeps the version path and strips only a trailing slash', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3425'), 'http://127.0.0.1:3425')
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3425/'), 'http://127.0.0.1:3425')
  // The version segment is the user's to choose: it must survive a save, so a
  // gateway on /v2 or /v3 stays reachable by editing one string.
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3425/v1'), 'http://127.0.0.1:3425/v1')
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3425/v1/'), 'http://127.0.0.1:3425/v1')
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3425/v2'), 'http://127.0.0.1:3425/v2')
  assert.equal(normalizeBaseUrl('https://example.com:8080/api/v3/'), 'https://example.com:8080/api/v3')
  // Query/fragment are never part of a base URL and would corrupt appended paths.
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3425/v1?x=1'), 'http://127.0.0.1:3425/v1')
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3425/v1#frag'), 'http://127.0.0.1:3425/v1')
  assert.throws(() => normalizeBaseUrl(''), /non-empty/)
  assert.throws(() => normalizeBaseUrl('not a url'), /not a valid URL/)
  assert.throws(() => normalizeBaseUrl('ftp://x'), /http\(s\)/)
  assert.throws(() => normalizeBaseUrl(42), /non-empty/)
})

test('normalizeEnabledModels dedupes and rejects junk', () => {
  assert.deepEqual(normalizeEnabledModels(undefined), [])
  assert.deepEqual(normalizeEnabledModels(['a', 'b', 'a', '  ']), ['a', 'b'])
  assert.throws(() => normalizeEnabledModels('a'), /array/)
  assert.throws(() => normalizeEnabledModels([42]), /array of model ids/)
})

test('normalizePageSettings keeps known fields and drops unknown keys', () => {
  assert.deepEqual(normalizePageSettings({ baseUrl: 'http://x/', apiKey: 'k', enabledModels: ['m'], evil: 1 }), {
    baseUrl: 'http://x',
    apiKey: 'k',
    enabledModels: ['m'],
  })
  assert.deepEqual(normalizePageSettings({}), {})
  assert.throws(() => normalizePageSettings(null), /object/)
  assert.throws(() => normalizePageSettings({ baseUrl: 'bogus' }), /valid URL/)
})

test('normalizePageSettings accepts the composer-icon toggle and refuses non-booleans', () => {
  assert.deepEqual(normalizePageSettings({ showComposerIcon: false }), { showComposerIcon: false })
  assert.deepEqual(normalizePageSettings({ showComposerIcon: true }), { showComposerIcon: true })
  assert.deepEqual(normalizePageSettings({}), {})
  // Absent stays absent: the view reads it as "shown" for older documents.
  assert.equal('showComposerIcon' in normalizePageSettings({ apiKey: 'k' }), false)
  assert.throws(() => normalizePageSettings({ showComposerIcon: 'yes' }), /boolean/)
})

test('normalizePageSettings accepts the Web Key and refuses non-strings', () => {
  assert.deepEqual(normalizePageSettings({ webKey: '  web-secret  ' }), { webKey: 'web-secret' })
  assert.equal('webKey' in normalizePageSettings({}), false)
  assert.throws(() => normalizePageSettings({ webKey: '' }), /non-empty/)
  assert.throws(() => normalizePageSettings({ webKey: 7 }), /non-empty string/)
})

test('normalizePageSettings accepts the MCP toggle and refuses non-booleans', () => {
  assert.deepEqual(normalizePageSettings({ mcpEnabled: true }), { mcpEnabled: true })
  assert.deepEqual(normalizePageSettings({ mcpEnabled: false }), { mcpEnabled: false })
  // Absent stays absent so an old document reads as "off" and never starts the hub.
  assert.equal('mcpEnabled' in normalizePageSettings({}), false)
  assert.throws(() => normalizePageSettings({ mcpEnabled: 'yes' }), /boolean/)
})

test('normalizePageSettings accepts the hide-get_skill toggle and refuses non-booleans', () => {
  assert.deepEqual(normalizePageSettings({ mcpHideGetSkill: true }), { mcpHideGetSkill: true })
  assert.deepEqual(normalizePageSettings({ mcpHideGetSkill: false }), { mcpHideGetSkill: false })
  assert.equal('mcpHideGetSkill' in normalizePageSettings({ apiKey: 'k' }), false)
  assert.throws(() => normalizePageSettings({ mcpHideGetSkill: 'yes' }), /boolean/)
})

test('normalizePageSettings accepts the skills startup toggle and refuses non-booleans', () => {
  assert.deepEqual(normalizePageSettings({ skillsAutoCheck: true }), { skillsAutoCheck: true })
  assert.deepEqual(normalizePageSettings({ skillsAutoCheck: false }), { skillsAutoCheck: false })
  // Absent stays absent so an old document reads as "off" (manual sync only).
  assert.equal('skillsAutoCheck' in normalizePageSettings({ apiKey: 'k' }), false)
  assert.throws(() => normalizePageSettings({ skillsAutoCheck: 'yes' }), /boolean/)
})

test('normalizePageSettings validates the skill directory mode and keeps absent as default', () => {
  assert.deepEqual(normalizePageSettings({ skillsDirMode: 'dsh' }), { skillsDirMode: 'dsh' })
  assert.deepEqual(normalizePageSettings({ skillsDirMode: 'agents' }), { skillsDirMode: 'agents' })
  assert.equal('skillsDirMode' in normalizePageSettings({ apiKey: 'k' }), false)
  assert.equal(normalizeSkillsDirMode('agents'), 'agents')
  assert.throws(() => normalizePageSettings({ skillsDirMode: 'custom' }), /skillsDirMode must be one of/)
  assert.throws(() => normalizePageSettings({ skillsDirMode: 1 }), /skillsDirMode must be one of/)
})

test('normalizePageSettings 校验并规范化网页搜索字段，resolveEffectiveSearchSettings 按字段覆盖', () => {
  assert.deepEqual(
    normalizePageSettings({ searchMode: 'model', searchModel: '  codex/gpt-5.4-mini  ', searchMaxUses: 8 }),
    { searchMode: 'model', searchModel: 'codex/gpt-5.4-mini', searchMaxUses: 8 },
  )
  assert.deepEqual(normalizePageSettings({ searchMode: 'mcp', searchModel: '   ' }), { searchMode: 'mcp', searchModel: '' })
  assert.throws(() => normalizePageSettings({ searchMode: 'invalid' }), /searchMode/)
  assert.throws(() => normalizePageSettings({ searchModel: 123 }), /searchModel/)
  assert.throws(() => normalizePageSettings({ searchMaxUses: 0 }), /searchMaxUses/)
  assert.throws(() => normalizePageSettings({ searchMaxUses: 21 }), /searchMaxUses/)
  assert.throws(() => normalizePageSettings({ searchMaxUses: 2.5 }), /searchMaxUses/)

  const patch = { mode: 'mcp' as const, model: 'patch/model', maxUses: 5 }
  assert.deepEqual(resolveEffectiveSearchSettings(patch, {}), patch)
  assert.deepEqual(
    resolveEffectiveSearchSettings(patch, { searchMode: 'model', searchModel: 'page/model' }),
    { mode: 'model', model: 'page/model', maxUses: 5 },
  )
})

test('resolveEffectiveEndpoint prefers the page per field', () => {
  const patch = { baseUrl: 'http://127.0.0.1:3425', apiKey: 'not-needed' }
  assert.deepEqual(resolveEffectiveEndpoint(patch, {}), patch)
  assert.deepEqual(resolveEffectiveEndpoint(patch, { baseUrl: 'http://other' }), { baseUrl: 'http://other', apiKey: 'not-needed' })
  assert.deepEqual(resolveEffectiveEndpoint(patch, { apiKey: 'secret' }), { baseUrl: 'http://127.0.0.1:3425', apiKey: 'secret' })
})

test('defaultSettingsPath lives next to the plugin data dir', () => {
  assert.equal(defaultSettingsPath('/tmp/x'), join('/tmp/x', 'settings.json'))
})

test('SettingsStore round-trips through a file and notifies listeners', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-settings-'))
  const store = new SettingsStore({ path: join(dir, 'settings.json') })
  assert.deepEqual(store.get(), {})
  let notifications = 0
  const off = store.onChange(() => {
    notifications += 1
  })
  const saved = await store.save({ baseUrl: 'http://127.0.0.1:3425/', apiKey: 'k', enabledModels: ['a'] })
  assert.deepEqual(saved, { baseUrl: 'http://127.0.0.1:3425', apiKey: 'k', enabledModels: ['a'] })
  assert.equal(notifications, 1)
  off()
  // partial save merges
  await store.save({ apiKey: 'k2' })
  assert.equal(store.get().apiKey, 'k2')
  assert.equal(store.get().baseUrl, 'http://127.0.0.1:3425')
  // a fresh store loads the persisted file
  const reloaded = new SettingsStore({ path: join(dir, 'settings.json') })
  await reloaded.load()
  assert.deepEqual(reloaded.get(), { baseUrl: 'http://127.0.0.1:3425', apiKey: 'k2', enabledModels: ['a'] })
  await assert.rejects(store.save({ baseUrl: 'bogus' }), /valid URL/)
})

test('SettingsStore without a path stays in memory', async () => {
  const store = new SettingsStore()
  await store.load()
  await store.save({ enabledModels: ['x'] })
  assert.deepEqual(store.get().enabledModels, ['x'])
})

test('only a durable candidate is published, and queued updates merge against the last commit', async () => {
  const { readFileSync } = await import('node:fs')
  const path = join(mkdtempSync(join(tmpdir(), 'magpie-commit-')), 'settings.json')
  const store = new SettingsStore({ path })
  await store.save({ baseUrl: 'https://example.invalid/v1', apiKey: 'first', enabledModels: ['a'] })
  const published: string[] = []
  store.onChange(() => published.push(store.get().apiKey!))
  let checks = 0
  const failed = store.save({ apiKey: crypto.randomUUID() }, () => {
    assert.equal(store.get().apiKey, 'first')
    if (++checks === 2) throw new Error('reject just before rename')
  })
  const second = store.save({ enabledModels: ['b'] })
  assert.equal(store.get().apiKey, 'first')
  await assert.rejects(failed, /before rename/)
  await second
  assert.deepEqual(published, ['first'])
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), store.get())
  assert.deepEqual(store.get().enabledModels, ['b'])
  await Promise.all([store.save({ apiKey: 'next' }), store.save({ showComposerIcon: false })])
  assert.equal(store.get().apiKey, 'next')
  assert.equal(store.get().showComposerIcon, false)
  await store.save({ enabledModels: null })
  assert.equal(store.get().enabledModels, undefined)
  assert.equal('enabledModels' in JSON.parse(readFileSync(path, 'utf8')), false)
})

test('deferred legacy migration requires the original settings and backend generation', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs')
  for (const scenario of ['same', 'replaced', 'saved']) {
    const path = join(mkdtempSync(join(tmpdir(), 'magpie-deferred-')), 'settings.json')
    writeFileSync(path, JSON.stringify({ apiKey: 'old', hiddenModels: ['b'] }))
    const store = new SettingsStore({ path })
    await store.initialize()
    assert.equal(store.get().apiKey, 'old')
    if (scenario === 'saved') await store.save({ apiKey: 'new', enabledModels: ['b'] })
    await store.finishMigration(['a', 'b'], () => scenario !== 'replaced')
    const disk = JSON.parse(readFileSync(path, 'utf8'))
    if (scenario === 'same') assert.deepEqual(disk.enabledModels, ['a'])
    if (scenario === 'replaced') assert.deepEqual(disk.hiddenModels, ['b'])
    if (scenario === 'saved') assert.deepEqual(disk, { apiKey: 'new', enabledModels: ['b'] })
  }
})

test('corrupt settings file reads as empty instead of throwing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-settings-'))
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(dir, 'settings.json'), '{broken')
  const store = new SettingsStore({ path: join(dir, 'settings.json') })
  assert.deepEqual(await store.load(), {})
})

function fakeFetch(body: unknown) {
  return (async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch
}

const gatewayBody = {
  data: [
    { id: 'a', native_endpoints: ['/v1/chat/completions'], reasoning: false },
    { id: 'b', native_endpoints: ['/v1/responses'], reasoning: true, supported_reasoning_levels: [{ effort: 'low' }] },
  ],
}

test('catalog allowlist narrows the picker but keeps resolveModel working', async () => {
  const catalog = new ModelCatalog({ fetchImpl: fakeFetch(gatewayBody), baseUrl: 'http://127.0.0.1:3425' })
  try {
    await catalog.refreshOnce()
    assert.deepEqual(catalog.list(), ['a', 'b'])
    // An allowlist is exact membership: 'b' is out even though the gateway serves it.
    catalog.setEnabled(['a'])
    assert.deepEqual(catalog.list(), ['a'])
    assert.deepEqual(catalog.enabled(), ['a'])
    assert.equal(catalog.isEnabled('a'), true)
    assert.equal(catalog.isEnabled('b'), false)
    assert.equal(catalog.decision('b').allowed, false)
    assert.equal(catalog.decision('b').source, 'not_enabled_by_settings')
    assert.equal(catalog.reasoningFor('b')?.efforts.map((e) => e.id).join(','), 'low')
    // null restores inheritance of the whole directory.
    catalog.setEnabled(null)
    assert.deepEqual(catalog.list(), ['a', 'b'])
    assert.equal(catalog.enabled(), null)
  } finally {
    catalog.stop()
  }
})

test('an empty allowlist offers nothing, unlike the old empty blacklist', async () => {
  const catalog = new ModelCatalog({ fetchImpl: fakeFetch(gatewayBody), baseUrl: 'http://127.0.0.1:3425' })
  try {
    await catalog.refreshOnce()
    catalog.setEnabled([])
    assert.deepEqual(catalog.list(), [])
    assert.deepEqual(catalog.directory(), ['a', 'b'])
  } finally {
    catalog.stop()
  }
})

test('the allowlist also filters the static fallback while pending', async () => {
  const fail = (async () => {
    throw new Error('down')
  }) as typeof fetch
  const catalog = new ModelCatalog({ fetchImpl: fail, baseUrl: 'http://127.0.0.1:3425' })
  await catalog.refreshOnce()
  const total = catalog.list().length
  assert.ok(total > 0)
  const keep = catalog.list()[0] as string
  catalog.setEnabled([keep])
  assert.deepEqual(catalog.list(), [keep])
  assert.equal(catalog.list().length, total > 1 ? 1 : total)
  catalog.stop()
})

test('catalog setBaseUrl switches the refresh origin', async () => {
  const seen: string[] = []
  const impl = (async (url: string | URL) => {
    seen.push(String(url))
    return new Response(JSON.stringify(gatewayBody), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const catalog = new ModelCatalog({ fetchImpl: impl, baseUrl: 'http://one/v1' })
  try {
    await catalog.refreshOnce()
    catalog.setBaseUrl('http://two/v2/')
    assert.equal(catalog.baseUrl, 'http://two/v2')
    await catalog.refreshOnce()
    assert.ok(seen.some((url) => url.startsWith('http://two/v2/models')))
  } finally {
    catalog.stop()
  }
})

test('isConfigured requires both URL and key', async () => {
  const { isConfigured } = await import('../src/settings.ts')
  assert.equal(isConfigured({ baseUrl: '', apiKey: '' }), false)
  assert.equal(isConfigured({ baseUrl: 'http://x', apiKey: '' }), false)
  assert.equal(isConfigured({ baseUrl: '', apiKey: 'k' }), false)
  assert.equal(isConfigured({ baseUrl: 'http://x', apiKey: 'k' }), true)
})

test('empty apiKey is rejected on save', async () => {
  assert.throws(() => normalizePageSettings({ apiKey: '' }), /apiKey is required/)
  assert.throws(() => normalizePageSettings({ apiKey: '   ' }), /apiKey is required/)
})

test('apiKey surrounding whitespace is trimmed on save', async () => {
  assert.deepEqual(normalizePageSettings({ apiKey: '  k  ' }), { apiKey: 'k' })
})

test('legacy hiddenModels converts to the inverse allowlist', () => {
  // The old document said "hide these"; the new one says "offer these". Reading
  // it unchanged would offer exactly the models the user had removed.
  const known = ['zcode/a', 'zcode/b', 'zcode/c', 'qoder/qfmodel']
  const { settings, migrated } = migrateLegacySettings({ baseUrl: 'http://gw/v1', apiKey: 'k', hiddenModels: ['zcode/b', 'zcode/c'] }, known)
  assert.equal(migrated, true)
  assert.deepEqual(settings, {
    baseUrl: 'http://gw/v1',
    apiKey: 'k',
    enabledModels: ['zcode/a', 'qoder/qfmodel'],
    migratedFromHiddenModels: true,
  })
  assert.equal('hiddenModels' in settings, false, 'the blacklist key is gone')
})

test('migration is idempotent: an already-converted document is left alone', () => {
  const already = { enabledModels: ['a'], migratedFromHiddenModels: true as const }
  const { settings, migrated } = migrateLegacySettings(already, ['a', 'b'])
  assert.equal(migrated, false)
  assert.deepEqual(settings, already)
})

test('a converted document that still carries hiddenModels is not inverted twice', () => {
  // Belt and braces: if a stray hiddenModels survived alongside the marker, the
  // marker wins — re-inverting would silently change which models are offered.
  const { settings, migrated } = migrateLegacySettings(
    { enabledModels: ['a'], hiddenModels: ['a'], migratedFromHiddenModels: true },
    ['a', 'b'],
  )
  assert.equal(migrated, false)
  assert.deepEqual(settings.enabledModels, ['a'])
})

test('migration without a known directory inherits instead of guessing', () => {
  // Cold start with an unreachable gateway: the allowlist cannot be computed, so
  // the document falls back to "inherit everything" rather than to a list that
  // might drop models the user can still use.
  const { settings, migrated } = migrateLegacySettings({ hiddenModels: ['zcode/b'] })
  assert.equal(migrated, true)
  assert.equal(settings.enabledModels, undefined)
  assert.equal(settings.migratedFromHiddenModels, true)
})

test('a file with neither shape is not treated as legacy', () => {
  const { settings, migrated } = migrateLegacySettings({ baseUrl: 'http://gw/v1', apiKey: 'k' }, ['a'])
  assert.equal(migrated, false)
  assert.deepEqual(settings, { baseUrl: 'http://gw/v1', apiKey: 'k' })
})

test('load() rewrites a legacy file on disk exactly once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-migrate-'))
  const path = join(dir, 'settings.json')
  const { writeFileSync, readFileSync } = await import('node:fs')
  writeFileSync(path, JSON.stringify({ baseUrl: 'http://gw/v1', apiKey: 'k', hiddenModels: ['b'] }))

  const store = new SettingsStore({ path })
  const loaded = await store.load(['a', 'b', 'c'])
  assert.deepEqual(loaded.enabledModels, ['a', 'c'])

  const onDisk = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  assert.equal('hiddenModels' in onDisk, false)
  assert.deepEqual(onDisk.enabledModels, ['a', 'c'])
  assert.equal(onDisk.migratedFromHiddenModels, true)

  // A second boot must not re-invert the already-converted file.
  const again = new SettingsStore({ path })
  assert.deepEqual((await again.load(['a', 'b', 'c'])).enabledModels, ['a', 'c'])
})

// --- pre-0.5 compatibility: read-only fallback, migrate on first save --------

/** Create a new-style data dir plus a legacy dir, returning both settings paths. */
function twoDirs() {
  const newDir = mkdtempSync(join(tmpdir(), 'magpie-new-'))
  const oldDir = mkdtempSync(join(tmpdir(), 'magpie-old-'))
  return {
    newDir,
    oldDir,
    newPath: join(newDir, 'settings.json'),
    oldPath: join(oldDir, 'settings.json'),
  }
}

test('read falls back to the legacy file when the new one is absent', async () => {
  const { newPath, oldPath } = twoDirs()
  const { writeFileSync, existsSync } = await import('node:fs')
  writeFileSync(oldPath, JSON.stringify({ baseUrl: 'http://old/v1', apiKey: 'sk-old', enabledModels: ['a'] }))

  const store = new SettingsStore({ path: newPath, legacyPath: oldPath })
  const read = await store.read()
  assert.deepEqual(read, { baseUrl: 'http://old/v1', apiKey: 'sk-old', enabledModels: ['a'] })
  // Read-only: nothing written, nothing deleted yet.
  assert.equal(existsSync(newPath), false)
  assert.equal(existsSync(oldPath), true)
})

test('the first save writes the full document to the new path and deletes the legacy file', async () => {
  const { newPath, oldPath } = twoDirs()
  const { writeFileSync, readFileSync, existsSync } = await import('node:fs')
  writeFileSync(oldPath, JSON.stringify({ baseUrl: 'http://old/v1', apiKey: 'sk-old', enabledModels: ['a'] }))

  const store = new SettingsStore({ path: newPath, legacyPath: oldPath })
  await store.load()
  // Model-list autosave posts only enabledModels — must not lose the credentials.
  await store.save({ enabledModels: ['a', 'b'] })

  const onNew = JSON.parse(readFileSync(newPath, 'utf8')) as Record<string, unknown>
  assert.equal(onNew.baseUrl, 'http://old/v1')
  assert.equal(onNew.apiKey, 'sk-old')
  assert.deepEqual(onNew.enabledModels, ['a', 'b'])
  assert.equal(existsSync(oldPath), false, 'legacy file is removed once the new one is written')
})

test('a populated new file wins and the legacy file is never touched', async () => {
  const { newPath, oldPath } = twoDirs()
  const { writeFileSync, readFileSync, existsSync } = await import('node:fs')
  writeFileSync(newPath, JSON.stringify({ baseUrl: 'http://new/v1', apiKey: 'sk-new', enabledModels: [] }))
  writeFileSync(oldPath, JSON.stringify({ baseUrl: 'http://old/v1', apiKey: 'sk-old' }))

  const store = new SettingsStore({ path: newPath, legacyPath: oldPath })
  await store.load()
  await store.save({ enabledModels: ['x'] })

  assert.equal((JSON.parse(readFileSync(newPath, 'utf8')) as { apiKey: string }).apiKey, 'sk-new')
  assert.equal(existsSync(oldPath), true, 'a legacy file is only removed when it was the source')
})

test('an explicit dataDir never reads or deletes a legacy file', async () => {
  const { newPath, oldPath } = twoDirs()
  const { writeFileSync, existsSync } = await import('node:fs')
  writeFileSync(oldPath, JSON.stringify({ baseUrl: 'http://old/v1', apiKey: 'sk-old' }))

  // legacyPath undefined == the caller owns the path.
  const store = new SettingsStore({ path: newPath })
  assert.deepEqual(await store.read(), {})
  await store.save({ enabledModels: ['a'] })
  assert.equal(existsSync(oldPath), true)
})

test('a corrupt legacy file is not written to the new path', async () => {
  const { newPath, oldPath } = twoDirs()
  const { writeFileSync, existsSync } = await import('node:fs')
  writeFileSync(oldPath, '{ this is not json')

  const store = new SettingsStore({ path: newPath, legacyPath: oldPath })
  const read = await store.load()
  assert.deepEqual(read, {})
  // Guard: a partial (autosave) write is refused because the source was unreadable.
  await assert.rejects(store.save({ enabledModels: ['a'] }), /unreadable/)
  assert.equal(existsSync(newPath), false, 'the corrupt source must not be frozen into the new path')
  // A complete save (with credentials) is allowed and clears the degraded state.
  await store.save({ baseUrl: 'http://new/v1', apiKey: 'sk-new', enabledModels: ['a'] })
  assert.equal(existsSync(newPath), true)
})

test('concurrent saves from two stores do not clobber each other', async () => {
  const { newPath } = twoDirs()
  const { readFileSync, existsSync } = await import('node:fs')
  const a = new SettingsStore({ path: newPath })
  const b = new SettingsStore({ path: newPath })
  await a.load()
  await b.load()
  await Promise.all([a.save({ baseUrl: 'http://a/v1', apiKey: 'ka', enabledModels: ['a'] }), b.save({ baseUrl: 'http://b/v1', apiKey: 'kb', enabledModels: ['b'] })])
  assert.equal(existsSync(newPath), true)
  const onDisk = JSON.parse(readFileSync(newPath, 'utf8')) as { baseUrl: string; apiKey: string }
  // Either write may win, but the file must be complete and valid — never a torn mix.
  assert.ok(['http://a/v1', 'http://b/v1'].includes(onDisk.baseUrl))
  assert.ok(['ka', 'kb'].includes(onDisk.apiKey))
})

test('the plugin-owned state directory and settings file stay private', { skip: process.platform === 'win32' }, async () => {
  const { statSync, chmodSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'magpie-private-'))
  const dir = join(root, 'state')
  const path = join(dir, 'settings.json')
  const previous = process.umask(0o022)
  try {
    const store = new SettingsStore({ path, privateDir: true })
    await store.save({ baseUrl: 'http://gw/v1', apiKey: 'private-gateway-key' })
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(path).mode & 0o777, 0o600)

    // A file written by an older version (permissive umask) is repaired on
    // read, and a later save keeps it private.
    chmodSync(path, 0o644)
    chmodSync(dir, 0o755)
    const reopened = new SettingsStore({ path, privateDir: true })
    assert.equal((await reopened.read()).apiKey, 'private-gateway-key')
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(path).mode & 0o777, 0o600)
    await reopened.save({ enabledModels: ['a'] })
    assert.equal(statSync(path).mode & 0o777, 0o600)

    // Creating a missing directory directly applies the same mode.
    const fresh = join(root, 'fresh', 'settings.json')
    await new SettingsStore({ path: fresh, privateDir: true }).save({ apiKey: 'k' })
    assert.equal(statSync(join(root, 'fresh')).mode & 0o777, 0o700)
    assert.equal(statSync(fresh).mode & 0o777, 0o600)
  } finally {
    process.umask(previous)
  }
})

test("an explicit dataDir keeps the user's directory permissions", { skip: process.platform === 'win32' }, async () => {
  const { statSync, chmodSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'magpie-explicit-'))
  chmodSync(dir, 0o755)
  const path = join(dir, 'settings.json')
  const store = new SettingsStore({ path })
  await store.save({ apiKey: 'k' })
  // The directory belongs to the user; only the credential file is tightened.
  assert.equal(statSync(dir).mode & 0o777, 0o755)
  assert.equal(statSync(path).mode & 0o777, 0o600)
})
