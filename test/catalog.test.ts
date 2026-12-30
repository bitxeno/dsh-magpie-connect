import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalEfforts,
  decodeMagpieModels,
  decodeModel,
  displayNameFor,
  effortsFor,
  fetchMagpieModels,
  ModelCatalog,
  modelApiForEntry,
  normalizeEffort,
  requiresResponsesApiEntry,
  staticMagpieModels,
  thinkingLevelMapFor,
} from '../src/adapter/catalog.ts'

function fakeFetch(routes: Record<string, unknown>) {
  return (async (url: string | URL) => {
    const key = String(url).replace(/\?.*$/, '')
    const body = routes[key] ?? routes['*']
    if (body instanceof Error) throw body
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

const gatewayBody = {
  data: [
    {
      id: 'vercel/openai/gpt-4.1',
      display_name: 'openai/gpt-4.1',
      magpie_label: 'openai/gpt-4.1 · Vercel',
      context_window: 1047576,
      max_output_tokens: 32768,
      modalities: { input: ['text', 'image'] },
      native_endpoints: ['/v1/chat/completions'],
      reasoning: false,
      supported_reasoning_levels: [],
    },
    {
      id: 'opencode-zen/muse-spark-1.3-contributor-free',
      display_name: 'Muse Spark 1.3 Free',
      magpie_label: 'Muse Spark 1.3 Free · OpenCode Zen',
      context_window: 1048576,
      max_output_tokens: 131072,
      modalities: { input: ['text', 'image'] },
      native_endpoints: ['/v1/responses'],
      reasoning: true,
      supported_reasoning_levels: [{ effort: 'minimal' }, { effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }],
    },
    {
      id: 'codex/gpt-5.6-terra',
      display_name: 'GPT-5.6-Terra',
      magpie_label: 'GPT-5.6-Terra · Codex',
      context_window: 272000,
      max_output_tokens: 128000,
      modalities: { input: ['text', 'image'] },
      native_endpoints: ['/v1/responses'],
      reasoning: true,
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }],
    },
    {
      id: 'opencode-zen/jev-1.13-free',
      display_name: 'jev-1.13-free',
      magpie_label: 'jev-1.13-free · OpenCode Zen',
      native_endpoints: ['/v1/chat/completions', '/v1/responses', '/v1/messages'],
      reasoning: false,
      supported_reasoning_levels: [],
    },
  ],
}

test('normalizeEffort keeps gateway levels and drops unknown spellings', () => {
  assert.equal(normalizeEffort('high'), 'high')
  assert.equal(normalizeEffort(' XHigh '), 'xhigh')
  assert.equal(normalizeEffort('none'), 'none')
  assert.equal(normalizeEffort('ultra'), 'ultra')
  assert.equal(normalizeEffort('bogus'), undefined)
  assert.equal(normalizeEffort(''), undefined)
  assert.equal(normalizeEffort(42), undefined)
})

test('canonicalEfforts dedupes and orders canonically (none first, ultra last)', () => {
  assert.deepEqual(canonicalEfforts([{ effort: 'ultra' }, { effort: 'low' }, { effort: 'low' }, { effort: 'none' }]), ['none', 'low', 'ultra'])
  assert.deepEqual(canonicalEfforts([]), undefined)
  assert.deepEqual(canonicalEfforts(undefined), undefined)
})

test('displayNameFor uses display_name and prefers the parsed magpie group', () => {
  assert.equal(
    displayNameFor({ id: 'codex/gpt-6-luna', display_name: 'GPT-6-Luna', magpie_label: 'GPT-6-Luna · Codex' }),
    'Codex/GPT-6-Luna',
  )
  assert.equal(
    displayNameFor({ id: 'workbuddy-ai/hy4free', display_name: 'Hy4', magpie_label: 'Hy4 · WorkBuddy AI' }),
    'WorkBuddy AI/Hy4',
  )
  // A short name containing the separator: split at the last one, then use
  // display_name directly (even when it differs from the label's left half).
  assert.equal(
    displayNameFor({ id: 'x/y', display_name: 'Canonical Name', magpie_label: 'A · B · Qoder' }),
    'Qoder/Canonical Name',
  )
})

test('displayNameFor falls back to a capitalized id group when magpie group is absent', () => {
  assert.equal(displayNameFor({ id: 'codex/gpt-6-luna', display_name: 'GPT-6-Luna' }), 'Codex/GPT-6-Luna')
  assert.equal(displayNameFor({ id: 'workbuddy-ai/hy4free', display_name: 'Hy4', magpie_label: 'Hy4 ·   ' }), 'Workbuddy-ai/Hy4')
  assert.equal(displayNameFor({ id: 'auto/gpt-6-luna', display_name: 'GPT-6 Luna' }), 'Auto/GPT-6 Luna')
  assert.equal(displayNameFor({ id: 'auto/gpt-6-luna', display_name: 'GPT-6 Luna', magpie_label: 'GPT-6 Luna · routing group' }), 'Auto/GPT-6 Luna')
  assert.equal(displayNameFor({ id: 'group/free', display_name: 'free', magpie_label: 'free · routing group' }), 'Group/free')
  assert.equal(displayNameFor({ id: 'group/free', display_name: 'free', magpie_label: 'free · Better Name' }), 'Group/free')
  assert.equal(displayNameFor({ id: 'autodev/x', display_name: 'X', magpie_label: 'X · AutoDev' }), 'AutoDev/X')
  assert.equal(displayNameFor({ id: '/x', display_name: 'X', magpie_label: 'X · ' }), '/x')
})

test('displayNameFor uses display_name exactly and falls back to id if it is absent', () => {
  assert.equal(displayNameFor({ id: 'codex/gpt-6-luna', magpie_label: 'GPT-6 · Codex' }), 'codex/gpt-6-luna')
  assert.equal(displayNameFor({ id: 'codex/gpt-6-luna', display_name: '', magpie_label: 'GPT-6 · Codex' }), 'codex/gpt-6-luna')
  assert.equal(displayNameFor({ id: 'a/b', display_name: 'Nice Name', magpie_label: 42 as unknown }), 'A/Nice Name')
  assert.equal(displayNameFor({ id: 'x', display_name: 'X' }), 'X/X')
})


test('decodeModel reads gateway fields with fallbacks', () => {
  const chat = decodeModel(gatewayBody.data[0])
  assert.equal(chat?.id, 'vercel/openai/gpt-4.1')
  assert.equal(chat?.displayName, 'Vercel/openai/gpt-4.1')
  assert.equal(chat?.contextWindow, 1047576)
  assert.equal(chat?.maxTokens, 32768)
  assert.equal(chat?.image, true)
  assert.deepEqual(chat?.nativeEndpoints, ['/v1/chat/completions'])
  assert.equal(chat?.reasoning, false)
  const minimal = decodeModel(gatewayBody.data[3])
  assert.equal(minimal?.image, false)
  assert.equal(minimal?.contextWindow, undefined)
  assert.equal(decodeModel(null), undefined)
  assert.equal(decodeModel({}), undefined)
})

test('decodeMagpieModels keys entries by id', () => {
  const models = decodeMagpieModels(gatewayBody)
  assert.equal(models.size, 4)
  assert.equal(models.get('codex/gpt-5.6-terra')?.efforts?.includes('ultra'), true)
  assert.equal(decodeMagpieModels(null).size, 0)
  assert.equal(decodeMagpieModels({}).size, 0)
})

test('requiresResponsesApiEntry prefers completions whenever advertised', () => {
  assert.equal(requiresResponsesApiEntry(['/v1/responses']), true)
  assert.equal(requiresResponsesApiEntry(['/v1/chat/completions']), false)
  assert.equal(requiresResponsesApiEntry(['/v1/chat/completions', '/v1/responses']), false)
  assert.equal(requiresResponsesApiEntry([]), false)
  assert.equal(modelApiForEntry(['/v1/responses']), 'openai-responses')
  assert.equal(modelApiForEntry(['/v1/chat/completions']), 'openai-completions')
})

test('thinkingLevelMapFor covers only the pi-ai ladder (none/ultra stay out)', () => {
  assert.deepEqual(thinkingLevelMapFor(['none', 'low', 'medium', 'ultra']), {
    off: null,
    minimal: null,
    low: 'low',
    medium: 'medium',
    high: null,
    xhigh: null,
    max: null,
  })
  assert.equal(thinkingLevelMapFor(undefined).max, null)
})

test('effortsFor builds the picker ladder in canonical order', () => {
  assert.deepEqual(effortsFor(['ultra', 'high', 'none', 'low']).map((effort) => effort.id), ['none', 'low', 'high', 'ultra'])
  assert.deepEqual(effortsFor(undefined), [])
})

test('fetchMagpieModels appends only the resource to the configured API root', async () => {
  const models = await fetchMagpieModels('http://127.0.0.1:3425/v1/', fakeFetch({ 'http://127.0.0.1:3425/v1/models': gatewayBody }))
  assert.equal(models.size, 4)
  assert.equal(models.get('vercel/openai/gpt-4.1')?.image, true)
  await assert.rejects(fetchMagpieModels('http://127.0.0.1:3425/v1', fakeFetch({ 'http://127.0.0.1:3425/v1/models': { data: [] } })), /empty list/)
})

test('a versioned baseUrl is asked for its own version, never /v1 again', async () => {
  const seen: string[] = []
  const spy = (async (url: string | URL) => {
    seen.push(String(url))
    return new Response(JSON.stringify(gatewayBody), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  // The gateway versions its API: whatever version the user configured is the
  // prefix, so a /v3 deployment must not be asked for /v3/v1/models.
  await fetchMagpieModels('http://127.0.0.1:3425/v3', spy)
  assert.deepEqual(seen, ['http://127.0.0.1:3425/v3/models'])
})

test('catalog refreshes carry the gateway key (GET /models is key-guarded)', async () => {
  const auth: string[] = []
  const spy = (async (_url: string | URL, init?: RequestInit) => {
    auth.push(String((init?.headers as Record<string, string> | undefined)?.authorization ?? ''))
    return new Response(JSON.stringify(gatewayBody), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const catalog = new ModelCatalog({ fetchImpl: spy, baseUrl: 'http://127.0.0.1:3425/v1', apiKey: 'test-key' })
  try {
    await catalog.refreshOnce()
    // The gateway guards the directory with the same key as inference: a
    // keyless refresh is answered 401, and the picker silently keeps the
    // static snapshot instead of the live list.
    assert.deepEqual(auth, ['Bearer test-key'])
    assert.equal(catalog.list().length, 4)
  } finally {
    catalog.stop()
  }
})

test('a key-only change re-points the catalog and re-fetches with the new key', async () => {
  const auth: string[] = []
  const spy = (async (_url: string | URL, init?: RequestInit) => {
    auth.push(String((init?.headers as Record<string, string> | undefined)?.authorization ?? ''))
    return new Response(JSON.stringify(gatewayBody), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const catalog = new ModelCatalog({ fetchImpl: spy, baseUrl: 'http://127.0.0.1:3425/v1', apiKey: 'test-key' })
  try {
    await catalog.refreshOnce()
    catalog.setEndpoint('http://127.0.0.1:3425/v1', 'rotated-key')
    assert.equal(catalog.snapshot().total, 0)
    await catalog.refreshOnce()
    assert.deepEqual(auth, ['Bearer test-key', 'Bearer rotated-key'])
    // Only the fresh response can repopulate the directory.
    assert.equal(catalog.list().length, 4)
  } finally {
    catalog.stop()
  }
})

test('setEndpoint is a no-op when neither the root nor the key moved', async () => {
  const announced: string[] = []
  const catalog = new ModelCatalog({
    fetchImpl: fakeFetch({ 'http://127.0.0.1:3425/v1/models': gatewayBody }),
    baseUrl: 'http://127.0.0.1:3425/v1',
    apiKey: 'test-key',
    onInvalidate: () => announced.push('invalidate'),
  })
  try {
    await catalog.refreshOnce()
    assert.equal(announced.length, 1, 'the first fill announces')
    catalog.setEndpoint('http://127.0.0.1:3425/v1/', 'test-key')
    assert.equal(announced.length, 1, 'a redundant re-point does not announce')
  } finally {
    catalog.stop()
  }
})

test('a key switch rejects old replies and the previous account’s disk fallback', async () => {
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const cachePath = join(mkdtempSync(join(tmpdir(), 'magpie-switch-')), 'models.json')
  const old = JSON.stringify({ version: 3, updatedAt: Date.now(), entries: [{ id: 'legacy-private' }] })
  writeFileSync(cachePath, old)
  const baseUrl = 'https://example.invalid/v1'
  let finish!: () => void
  let reads = 0
  const catalog = new ModelCatalog({ baseUrl, apiKey: 'first', cachePath, fetchImpl: async () => {
    const call = ++reads
    if (call === 2) await new Promise<void>(resolve => { finish = resolve })
    if (call === 3) throw Error('unavailable')
    return Response.json({ data: [{ id: 'only-in-first' }] })
  } })
  await catalog.refreshOnce()
  assert.ok(catalog.directory().includes('only-in-first'))
  const revision = catalog.revision
  const delayed = catalog.refreshOnce()
  const nextKey = crypto.randomUUID()
  catalog.setEndpoint(baseUrl, nextKey)
  assert.notEqual(catalog.revision, revision)
  assert.equal(catalog.getEntry('only-in-first'), undefined)
  await catalog.refreshOnce()
  assert.equal(catalog.getEntry('only-in-first'), undefined)
  finish()
  await delayed
  assert.equal(catalog.getEntry('only-in-first'), undefined)
  assert.equal(catalog.getEntry('legacy-private'), undefined)
  const restarted = new ModelCatalog({ baseUrl, apiKey: nextKey, cachePath, fetchImpl: fakeFetch({ '*': Error('offline') }) })
  await restarted.refreshOnce()
  assert.equal(restarted.getEntry('legacy-private'), undefined)
  assert.equal(restarted.getEntry('only-in-first'), undefined)
  assert.equal(readFileSync(cachePath, 'utf8'), old)
})

test('an older refresh cannot undo discovery or cross an A to B to A switch', async () => {
  let release!: () => void
  const root = 'https://example.invalid/v1'
  const catalog = new ModelCatalog({ baseUrl: root, apiKey: 'A', fetchImpl: async () => {
    await new Promise<void>(resolve => { release = resolve })
    return Response.json({ data: [{ id: 'stale' }] })
  } })
  const delayed = catalog.refreshOnce()
  const fresh = decodeMagpieModels({ data: [{ id: 'new' }] })
  const discovery = catalog.beginRead()
  assert.equal(catalog.adoptDirectory(fresh, discovery), true)
  release()
  await delayed
  assert.deepEqual(catalog.directory(), ['new'])
  const oldAccount = catalog.account
  const oldDiscovery = catalog.beginRead()
  catalog.setEndpoint(root, 'B')
  catalog.setEndpoint(root, 'A')
  assert.notEqual(catalog.account, oldAccount)
  assert.equal(catalog.adoptDirectory(fresh, oldDiscovery), false)
  assert.equal(catalog.getEntry('new'), undefined)
})

test('a refresh started during discovery cannot overwrite the adopted rows or error state', async () => {
  for (const fails of [false, true]) {
    let release!: () => void
    let calls = 0
    const catalog = new ModelCatalog({ baseUrl: 'https://example.invalid/v1', fetchImpl: async () => {
      if (++calls === 1) {
        await new Promise<void>(resolve => { release = resolve })
        if (fails) throw Error('late refresh')
        return Response.json({ data: [{ id: 'stale' }] })
      }
      return Response.json({ data: [{ id: 'next' }] })
    } })
    const ticket = catalog.beginRead()
    const delayed = catalog.refreshOnce()
    const adopted = catalog.adoptDirectory(decodeMagpieModels({ data: [{ id: 'manual' }] }), ticket)
    const revision = catalog.revision
    release()
    await delayed
    assert.equal(adopted, true)
    assert.equal(catalog.revision, revision)
    assert.deepEqual(catalog.directory(), ['manual'])
    assert.equal(catalog.lastError, '')
    await catalog.refreshOnce()
    assert.deepEqual(catalog.directory(), ['next'])
  }
})

test('a failed refresh cannot cancel discovery, but a newer discovery or disposal can', async () => {
  const catalog = new ModelCatalog({ baseUrl: 'https://example.invalid/v1', fetchImpl: fakeFetch({ '*': Error('offline') }) })
  const fresh = decodeMagpieModels({ data: [{ id: 'fresh' }] })
  const old = catalog.beginRead()
  const current = catalog.beginRead()
  await catalog.refreshOnce()
  assert.match(catalog.lastError, /offline/)
  assert.equal(catalog.adoptDirectory(fresh, old), false)
  assert.equal(catalog.adoptDirectory(fresh, current), true)
  assert.equal(catalog.adoptDirectory(fresh, current), false, 'an adopted ticket is single-use')
  assert.equal(catalog.lastError, '')
  const pending = catalog.beginRead()
  catalog.stop()
  assert.equal(catalog.adoptDirectory(fresh, pending), false)
})

test('stopping during a refresh prevents late status writes and invalidations', async () => {
  const events: string[] = []
  let release!: () => void
  const catalog = new ModelCatalog({
    baseUrl: 'https://example.invalid/v1',
    fetchImpl: async () => {
      await new Promise<void>(resolve => { release = resolve })
      return Response.json(gatewayBody)
    },
    onRefresh: () => events.push('status'),
    onInvalidate: () => events.push('invalidate'),
  })
  const pending = catalog.refreshOnce()
  catalog.stop()
  release()
  await pending
  assert.deepEqual(events, [])
})

test('ModelCatalog exposes the live list with per-model metadata', async () => {
  const catalog = new ModelCatalog({ fetchImpl: fakeFetch({ 'http://127.0.0.1:3425/v1/models': gatewayBody }), baseUrl: 'http://127.0.0.1:3425/v1' })
  try {
    await catalog.refreshOnce()
    assert.deepEqual(catalog.list(), [
      'codex/gpt-5.6-terra',
      'opencode-zen/jev-1.13-free',
      'opencode-zen/muse-spark-1.3-contributor-free',
      'vercel/openai/gpt-4.1',
    ])
    assert.equal(catalog.requiresResponsesApi('opencode-zen/muse-spark-1.3-contributor-free'), true)
    assert.equal(catalog.requiresResponsesApi('vercel/openai/gpt-4.1'), false)
    assert.equal(catalog.requiresResponsesApi('opencode-zen/jev-1.13-free'), false)
    assert.equal(catalog.supportsImage('vercel/openai/gpt-4.1'), true)
    assert.equal(catalog.supportsImage('opencode-zen/jev-1.13-free'), false)
    assert.equal(catalog.thinks('vercel/openai/gpt-4.1'), false)
    assert.equal(catalog.thinks('opencode-zen/muse-spark-1.3-contributor-free'), true)
    const spark = catalog.reasoningFor('opencode-zen/muse-spark-1.3-contributor-free')
    assert.deepEqual(spark?.efforts.map((effort) => effort.id), ['minimal', 'low', 'medium', 'high', 'xhigh'])
    assert.equal(spark?.defaultEffort, 'medium')
    const terra = catalog.reasoningFor('codex/gpt-5.6-terra')
    assert.deepEqual(terra?.efforts.map((effort) => effort.id), ['low', 'ultra'])
    assert.equal(catalog.reasoningFor('vercel/openai/gpt-4.1'), undefined)
    assert.equal(catalog.contextWindowFor('vercel/openai/gpt-4.1'), 1047576)
    assert.equal(catalog.maxTokensFor('codex/gpt-5.6-terra'), 128000)
    assert.equal(catalog.snapshot().status, 'ready')
  } finally {
    catalog.stop()
  }
})

test('ModelCatalog falls back to the static snapshot while the gateway is down', async () => {
  const fail = (async () => {
    throw new Error('network down')
  }) as typeof fetch
  const catalog = new ModelCatalog({ fetchImpl: fail, baseUrl: 'http://127.0.0.1:3425' })
  await catalog.refreshOnce()
  assert.deepEqual(catalog.list(), staticMagpieModels.map((entry) => entry.id))
  assert.equal(catalog.decision('vercel/openai/gpt-4.1').allowed, true)
  assert.equal(catalog.decision('unknown-model').allowed, false)
  assert.equal(catalog.snapshot().status, 'pending')
  assert.equal(catalog.thinks('codex/gpt-5.6-terra'), true)
  assert.deepEqual(catalog.reasoningFor('codex/gpt-5.6-terra')?.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
  // Snapshot rows have no gateway group, so they use the id's first segment
  // as the group and retain their curated model name.
  assert.equal(staticMagpieModels.find((entry) => entry.id === 'codex/gpt-6-luna')?.displayName, 'Codex/GPT-6-Luna')
  catalog.stop()
})

test('a legacy on-disk cache keeps its ids but shows bare-id labels', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'magpie-cache-'))
  const cachePath = join(dir, 'magpie-models.json')
  // Written by an older build: no `version`, bare short names as displayName.
  const oldEntry = { id: 'codex/gpt-6-luna', displayName: 'GPT-6-Luna', contextWindow: 272000, maxTokens: 128000, image: true, nativeEndpoints: ['/v1/responses'], reasoning: true }
  writeFileSync(cachePath, JSON.stringify({ updatedAt: Date.now(), entries: [oldEntry] }))
  try {
    const fail = (async () => {
      throw new Error('network down')
    }) as typeof fetch
    const catalog = new ModelCatalog({ fetchImpl: fail, baseUrl: 'http://127.0.0.1:3425/v1', cachePath })
    await catalog.refreshOnce()
    // Ids and capabilities survive; the stale bare name is replaced by the id.
    assert.equal(catalog.getEntry('codex/gpt-6-luna')?.displayName, 'codex/gpt-6-luna')
    assert.equal(catalog.getEntry('codex/gpt-6-luna')?.contextWindow, 272000)
    catalog.stop()

    // A successful refresh rewrites the cache with the new schema + labels.
    const live = new ModelCatalog({
      fetchImpl: fakeFetch({ 'http://127.0.0.1:3425/v1/models': { data: [{ id: 'codex/gpt-6-luna', display_name: 'GPT-6-Luna', magpie_label: 'GPT-6-Luna · Codex', native_endpoints: ['/v1/responses'], reasoning: true }] } }),
      baseUrl: 'http://127.0.0.1:3425/v1',
      cachePath,
    })
    await live.refreshOnce()
    assert.equal(live.getEntry('codex/gpt-6-luna')?.displayName, 'Codex/GPT-6-Luna')
    const saved = JSON.parse(readFileSync(cachePath, 'utf8')) as { version: number; entries: Array<{ displayName: string }> }
    assert.equal(saved.version, 3)
    assert.equal(saved.entries[0]?.displayName, 'Codex/GPT-6-Luna')
    live.stop()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('start() fast-retries while the live catalog is empty, then settles', async () => {
  let calls = 0
  const flaky = (async (url: string | URL) => {
    if (String(url).includes('/v1/models')) {
      calls += 1
      if (calls <= 2) throw new Error('network not ready yet')
      return new Response(JSON.stringify(gatewayBody), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('unexpected')
  }) as typeof fetch
  const catalog = new ModelCatalog({ fetchImpl: flaky, baseUrl: 'http://127.0.0.1:3425/v1', startupRetryMs: 5, refreshSeconds: 3600 })
  try {
    await catalog.start()
    assert.equal(catalog.snapshot().total, 4)
    assert.equal(calls, 3)
  } finally {
    catalog.stop()
  }
})

test('unconfigured catalog exposes nothing and never fetches', async () => {
  let calls = 0
  const spy = (async () => {
    calls += 1
    throw new Error('must not fetch')
  }) as typeof fetch
  const catalog = new ModelCatalog({ fetchImpl: spy })
  try {
    assert.equal(catalog.configured, false)
    await catalog.refreshOnce()
    assert.equal(calls, 0)
    assert.deepEqual(catalog.list(), [])
    assert.deepEqual(catalog.decision('codex/gpt-5.6-terra'), { allowed: false, source: 'unconfigured', known: false })
    assert.equal(catalog.thinks('codex/gpt-5.6-terra'), false)
    assert.equal(catalog.reasoningFor('codex/gpt-5.6-terra'), undefined)
    assert.equal(catalog.lastError, 'magpie gateway API URL or key is not configured — set both on the Magpie settings page')
  } finally {
    catalog.stop()
  }
})

test('catalog announces only when the exposed set actually changed', async () => {
  const announced: string[] = []
  const catalog = new ModelCatalog({
    fetchImpl: fakeFetch({ 'http://127.0.0.1:3425/v1/models': gatewayBody }),
    baseUrl: 'http://127.0.0.1:3425/v1',
    refreshSeconds: 3600,
    onInvalidate: () => {
      announced.push('invalidate')
    },
  })
  try {
    await catalog.refreshOnce()
    assert.equal(announced.length, 1, 'first fill announces')
    // Same gateway answer: the exposed set is unchanged, so the refresh loop
    // must not wake the picker every interval.
    await catalog.refreshOnce()
    assert.equal(announced.length, 1, 'identical refresh does not announce')

    catalog.setEnabled(['codex/gpt-5.6-terra'])
    assert.equal(announced.length, 2, 'narrowing the allowlist announces')
    // Re-applying the same allowlist is a no-op.
    catalog.setEnabled(['codex/gpt-5.6-terra'])
    assert.equal(announced.length, 2, 'unchanged allowlist does not announce')
    catalog.setEnabled(null)
    assert.equal(announced.length, 3, 'restoring inheritance announces')

    catalog.setBaseUrl('')
    assert.equal(announced.length, 4, 'clearing the origin announces')
  } finally {
    catalog.stop()
  }
})

test('catalog announces when the gateway list itself moves', async () => {
  const announced: number[] = []
  const single = { data: [gatewayBody.data[0]] }
  let body: unknown = single
  const live = (async (url: string | URL) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch
  const catalog = new ModelCatalog({
    fetchImpl: live,
    baseUrl: 'http://127.0.0.1:3425/v1',
    refreshSeconds: 3600,
    onInvalidate: () => {
      announced.push(1)
    },
  })
  try {
    await catalog.refreshOnce()
    assert.equal(announced.length, 1, 'the first fill announces')
    body = gatewayBody
    await catalog.refreshOnce()
    assert.equal(announced.length, 2, 'a refresh that adds models announces')
  } finally {
    catalog.stop()
  }
})

test('clearing the baseUrl empties a previously live catalog', async () => {
  const catalog = new ModelCatalog({ fetchImpl: fakeFetch({ 'http://127.0.0.1:3425/v1/models': gatewayBody }), baseUrl: 'http://127.0.0.1:3425/v1' })
  try {
    await catalog.refreshOnce()
    assert.equal(catalog.list().length, 4)
    catalog.setBaseUrl('')
    assert.equal(catalog.configured, false)
    assert.deepEqual(catalog.list(), [])
  } finally {
    catalog.stop()
  }
})
