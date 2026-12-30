import { PENDING_RETRY_DELAY_MS, shouldRetryPending, type SnapshotStatus } from './load-retry.ts'
import type { ModelsReply } from './settings-cache.ts'

/** Shared by successive mounts on one connection. All saves, including the
 * connection form, go through the same barrier. Reset revokes queued work. */
export function createSettingsWrites() {
  const controller = new AbortController()
  const { signal } = controller
  let tail = Promise.resolve()

  function run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const result = tail.then(async () => {
      signal.throwIfAborted()
      const value = await task(signal)
      signal.throwIfAborted()
      return value
    })
    tail = result.then(() => {}, () => {})
    return result
  }

  async function idle(): Promise<void> {
    let observed: Promise<void>
    do {
      observed = tail
      await observed
      signal.throwIfAborted()
    } while (observed !== tail)
  }

  return { run, idle, signal, cancel: () => controller.abort() }
}

/** A single cancellable poll sequence serves both initial load and a saved
 * connection. Every callback checks ownership again after asynchronous work. */
export function createModelPoller(
  read: () => Promise<ModelsReply>,
  paint: (value: ModelsReply) => void,
  status: (state: 'pending' | 'ready' | 'failed') => void,
  delay = PENDING_RETRY_DELAY_MS,
) {
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function cancel(): void {
    generation++
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  function schedule(ticket: number, snapshot: SnapshotStatus, attempts: number): void {
    if (shouldRetryPending(snapshot, attempts)) {
      status('pending')
      timer = setTimeout(() => void refresh(ticket, attempts + 1), delay)
    } else {
      status(snapshot?.status === 'pending' || snapshot?.status === 'error' ? 'failed' : 'ready')
    }
  }

  async function refresh(ticket: number, attempts: number): Promise<void> {
    if (generation !== ticket) return
    try {
      const value = await read()
      if (generation !== ticket) return
      paint(value)
      schedule(ticket, value.snapshot, attempts)
    } catch {
      if (generation === ticket) status('failed')
    }
  }

  return {
    cancel,
    watch(snapshot: SnapshotStatus) { cancel(); schedule(generation, snapshot, 0) },
    reload() { cancel(); status('pending'); return refresh(generation, 0) },
  }
}
