import assert from 'node:assert/strict'
import test from 'node:test'
import { PENDING_RETRY_LIMIT } from '../src/client/load-retry.ts'
import { createModelPoller, createSettingsWrites } from '../src/client/settings-session.ts'

function latch() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  return { ready, release }
}

test('the next mount and changing the endpoint both wait for the previous model write', async () => {
  const writes = createSettingsWrites()
  const models = latch()
  const connection = latch()
  const order: string[] = []
  const first = writes.run(async () => { order.push('model'); await models.ready; order.push('model saved') })
  const second = writes.run(async () => { order.push('connection'); await connection.ready; order.push('connection saved') })
  const reopened = writes.idle().then(() => order.push('read'))
  await Promise.resolve()
  assert.deepEqual(order, ['model'])
  models.release()
  await first
  assert.ok(!order.includes('read'))
  connection.release()
  await Promise.all([second, reopened])
  assert.deepEqual(order, ['model', 'model saved', 'connection', 'connection saved', 'read'])
})

test('reset aborts the active request and prevents queued and delayed callbacks from writing', async () => {
  const old = createSettingsWrites()
  const writes: string[] = []
  const first = old.run(async signal => {
    writes.push('started')
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  })
  const queued = old.run(async () => writes.push('queued'))
  await Promise.resolve()
  old.cancel()
  await Promise.all([assert.rejects(first, { name: 'AbortError' }), assert.rejects(queued, { name: 'AbortError' })])
  await assert.rejects(old.run(async () => writes.push('late')), { name: 'AbortError' })
  await createSettingsWrites().run(async () => writes.push('next'))
  assert.deepEqual(writes, ['started', 'next'])
})

test('a failed write cannot wedge the connection or fake success', async () => {
  const queue = createSettingsWrites()
  await assert.rejects(queue.run(async () => { throw new Error('disk full') }), /disk full/)
  assert.equal(await queue.run(async () => 'next'), 'next')
  await queue.idle()
})

test('post-save pending rows are retried until ready without another settings read', { timeout: 3000 }, async () => {
  const complete = latch()
  let reads = 0
  const painted: string[] = []
  const poller = createModelPoller(
    async () => ({ snapshot: { status: ++reads === 3 ? 'ready' : 'pending' } }),
    value => painted.push(value.snapshot!.status!),
    state => { if (state === 'ready') complete.release() }, 1,
  )
  await poller.reload()
  await complete.ready
  assert.deepEqual(painted, ['pending', 'pending', 'ready'])
})

test('post-save retries are bounded and a failed refresh can be retried separately', { timeout: 3000 }, async () => {
  const complete = latch()
  const status: string[] = []
  let reads = 0
  const poller = createModelPoller(async () => {
    reads++
    if (reads === PENDING_RETRY_LIMIT + 2) throw Error('unavailable')
    return { snapshot: { status: reads > PENDING_RETRY_LIMIT + 2 ? 'ready' : 'pending' } }
  }, () => {}, state => { status.push(state); if (state === 'failed') complete.release() }, 1)
  await poller.reload()
  await complete.ready
  assert.equal(reads, 1 + PENDING_RETRY_LIMIT)
  await poller.reload()
  assert.equal(status.at(-1), 'failed')
  await poller.reload()
  assert.equal(status.at(-1), 'ready')
})

test('a delayed read from the previous mount cannot paint or restart polling', async () => {
  const delayed = latch()
  const updates: string[] = []
  const poller = createModelPoller(async () => {
    await delayed.ready
    return { snapshot: { status: 'pending' } }
  }, () => updates.push('paint'), state => updates.push(state), 1)
  const old = poller.reload()
  poller.cancel()
  delayed.release()
  await old
  assert.deepEqual(updates, ['pending'])
})
