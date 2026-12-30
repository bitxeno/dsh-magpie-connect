import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettingsCache, MODELS_API, PAGE_CACHE_TTL_MS, SETTINGS_API } from '../src/client/settings-cache.ts'

const first = '1'.repeat(32)
const second = '2'.repeat(32)
const row = (id: string) => ({
  id, displayName: id, image: false, responsesOnly: false, reasoning: true, efforts: ['low'], enabled: true,
})
const ready = { status: 'ready' }

test('a warm reopen revalidates once, keeps settings live, and does not slide the TTL', async () => {
  let now = 100
  const cache = createSettingsCache(() => now)
  const seen: string[] = []
  const read = async (path: string, revision: string) => {
    assert.equal(path, SETTINGS_API)
    seen.push(revision)
    return { baseUrl: String(now), revision: first, snapshot: ready, ...(revision === first ? {} : { models: [row('a')] }) }
  }
  await cache.load(read)
  now += PAGE_CACHE_TTL_MS - 1
  const hit = await cache.load(read)
  assert.equal(hit.settings.baseUrl, String(now))
  assert.deepEqual(hit.models.map(m => m.id), ['a'])
  now++
  await cache.load(read)
  now--
  await cache.load(read)
  assert.deepEqual(seen, ['none', first, 'none', 'none'])
})

test('cache copies rows and efforts in both directions and never replays secrets or diagnostics', async () => {
  const cache = createSettingsCache()
  const marker = crypto.randomUUID()
  const source = { ...row('a'), apiKey: marker, webKey: marker }
  await cache.load(async () => ({
    revision: first, apiKey: marker, webKey: marker, mcpError: marker,
    models: [source], snapshot: { ...ready, error: marker },
  }))
  source.id = 'changed'
  source.efforts.push('changed')
  const hit = async () => ({ revision: first, snapshot: ready })
  const painted = await cache.load(hit)
  assert.equal(JSON.stringify(painted).includes(marker), false)
  painted.models[0]!.id = 'edited'
  painted.models[0]!.efforts.length = 0
  const reopened = await cache.load(hit)
  assert.equal(reopened.models[0]?.id, 'a')
  assert.deepEqual(reopened.models[0]?.efforts, ['low'])
})

test('rotated revisions cannot replay the last account or bypass failed validation', async () => {
  const cache = createSettingsCache()
  await cache.load(async () => ({ revision: first, models: [row('old')], snapshot: ready }))
  await assert.rejects(cache.load(async () => { throw Error('offline') }), /offline/)
  const page = await cache.load(async () => ({ revision: second, models: [row('new')], snapshot: ready }))
  assert.deepEqual(page.models.map(m => m.id), ['new'])
})

test('older model rows without efforts can be cached and reopened', async () => {
  const cache = createSettingsCache()
  await cache.load(async () => ({ revision: first, models: [{ id: 'legacy' }], snapshot: ready }))
  const hit = await cache.load(async () => ({ revision: first, snapshot: ready }))
  assert.deepEqual(hit.models[0]?.efforts, [])
})

test('pending and error results miss, a model-only warm-up populates the next mount', async () => {
  const cache = createSettingsCache()
  for (const status of ['pending', 'error', 'pending']) {
    await cache.load(async (_path, revision) => {
      assert.equal(revision, 'none')
      return { revision: first, models: [], snapshot: { status } }
    })
  }
  await cache.refresh(async path => {
    assert.equal(path, MODELS_API)
    return { revision: second, models: [row('warm')], snapshot: ready }
  })
  const hit = await cache.load(async (_path, revision) => {
    assert.equal(revision, second)
    return { revision, snapshot: ready }
  })
  assert.equal(hit.models[0]?.id, 'warm')
})

test('a late request cannot overwrite a newer read or repopulate after invalidation', async () => {
  const cache = createSettingsCache()
  for (const reset of [false, true]) {
    let finish!: () => void
    const pending = cache.refresh(async () => {
      await new Promise<void>(resolve => { finish = resolve })
      return { revision: first, models: [row('old')], snapshot: ready }
    })
    if (reset) cache.clear()
    else await cache.refresh(async () => ({ revision: second, models: [row('new')], snapshot: ready }))
    finish()
    await pending
    await cache.load(async (_path, revision) => {
      assert.equal(revision, reset ? 'none' : second)
      return { revision: second, models: [], snapshot: ready }
    })
  }
})

test('a legacy host with no validator uses the original two reads on every visit', async () => {
  const cache = createSettingsCache()
  const calls: string[] = []
  const read = async (path: string) => {
    calls.push(path)
    return path === SETTINGS_API ? { baseUrl: 'https://example.invalid' } : { models: [row('a')], snapshot: ready }
  }
  await cache.load(read)
  assert.equal((await cache.load(read)).models[0]?.id, 'a')
  assert.deepEqual(calls, [SETTINGS_API, MODELS_API, SETTINGS_API, MODELS_API])
})
