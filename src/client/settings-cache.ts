import type { MagpieSettingsView } from '../settings.ts'
import type { SnapshotStatus } from './load-retry.ts'
import type { ModelRow } from './model-visibility.ts'

export const SETTINGS_API = '/api/magpie-settings'
export const MODELS_API = '/api/magpie-models'
export const PAGE_CACHE_TTL_MS = 30_000

export interface ModelsReply {
  models?: ModelRow[]
  revision?: string
  account?: string
  snapshot?: SnapshotStatus
}

type Read = (path: string, revision: string) => Promise<unknown>

// Only keep the fields displayed by the editor. Never retain a settings
// response, a POST body, diagnostic text or other fields added by the host.
function copyRows(rows: ModelRow[]): ModelRow[] {
  return rows.map(({ id, displayName, contextWindow, maxTokens, image, responsesOnly, reasoning, efforts, enabled, source }) => ({
    id, displayName, contextWindow, maxTokens, image, responsesOnly, reasoning, efforts: [...(efforts ?? [])], enabled, source,
  }))
}

/** The page revalidates on every mount, including within the TTL. This also
 * covers another tab switching keys at the same URL or a host hot reload. */
export function createSettingsCache(now: () => number = Date.now) {
  let cached: { rows: ModelRow[]; revision: string; account?: string; at: number } | undefined
  let sequence = 0

  function clear(): void {
    sequence += 1
    cached = undefined
  }

  function remember(ticket: number, { models, revision, account, snapshot }: ModelsReply): void {
    if (ticket !== sequence) return
    cached = models && revision && /^[0-9a-f]{32}$/.test(revision) &&
      (snapshot?.status === 'ready' || snapshot?.status === 'stale')
      ? { rows: copyRows(models), revision, account, at: now() }
      : undefined
  }

  async function load(read: Read) {
    const ticket = ++sequence
    const age = cached ? now() - cached.at : Infinity
    const entry = age >= 0 && age < PAGE_CACHE_TTL_MS ? cached : undefined
    const settings = await read(SETTINGS_API, entry?.revision ?? 'none') as MagpieSettingsView & ModelsReply
    if (entry && entry.account === settings.account && settings.revision === entry.revision && settings.models === undefined) {
      // A hit never extends the original TTL.
      return { settings, models: copyRows(entry.rows), snapshot: settings.snapshot }
    }
    // Older hosts ignore the opt-in header and still serve two endpoints.
    const reply = settings.models ? settings : await read(MODELS_API, 'none') as ModelsReply
    remember(ticket, reply)
    return { settings, models: reply.models ?? [], snapshot: reply.snapshot }
  }

  async function refresh(read: Read) {
    const ticket = ++sequence
    const reply = await read(MODELS_API, 'none') as ModelsReply
    remember(ticket, reply)
    return reply
  }

  return { load, refresh, clear }
}

export const settingsCache = createSettingsCache()
