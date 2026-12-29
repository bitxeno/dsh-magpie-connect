import { randomBytes } from 'node:crypto'
import { chmod, readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * Page-owned runtime settings, persisted to a local JSON file.
 *
 * Precedence for the effective endpoint: settings page (this file, only the
 * fields the user actually saved) > cordis patch config > built-in defaults.
 *
 * `enabledModels` is an **allowlist**, matching DSH's own Models settings: the
 * picker offers the intersection of the gateway directory and this list. `null`
 * (absent) means "inherit the whole directory", `[]` means "offer nothing", and
 * a populated array means exactly those ids. The old blacklist
 * (`hiddenModels`) could not express "the gateway added a model I don't want
 * yet"; an allowlist can, and it is why a model the gateway re-lists never
 * comes back on its own.
 */

/** Magpie 网页搜索模式：`'mcp'` 走网关原生 MCP 搜索，`'model'` 通过 Messages API 指定模型搜索。 */
export type MagpieSearchMode = 'mcp' | 'model'

/**
 * Where synced skills are written. Kept symbolic in settings (never an absolute
 * path) so the same document works across machines and platforms. Add future
 * modes here and in `src/skills-sync.ts`'s resolver table.
 */
export const SKILLS_DIR_MODES = ['dsh', 'agents'] as const
export type SkillsDirMode = (typeof SKILLS_DIR_MODES)[number]

export interface MagpiePageSettings {
  baseUrl?: string
  apiKey?: string
  /** Magpie Web Key; never returned to the browser, only its presence is. */
  webKey?: string
  /**
   * Allowlist of model ids the picker offers. `undefined` = inherit every model
   * the gateway serves; `[]` = offer none; otherwise exactly these ids.
   */
  enabledModels?: string[] | undefined
  /**
   * Whether the composer's routing-trace icon shows in the input box's right
   * tool row. Absent reads as shown (the pre-toggle behavior); `false` hides
   * it. The settings page's switch writes `true`/`false` explicitly.
   */
  showComposerIcon?: boolean
  /**
   * Whether the Magpie MCP hub is wired into DSH (`ctx.mcpManager`). Absent
   * reads as `false`: an MCP server is a live connection to the gateway and must
   * never start on its own — the settings page only starts it after the user
   * ticks the box and saves. Only meaningful together with a saved endpoint.
   */
  mcpEnabled?: boolean
  /**
   * Whether to hide Magpie's `get_skill` MCP tool so the model reads skills
   * through DSH's native local `skill` tool. Absent reads as `false`.
   */
  mcpHideGetSkill?: boolean
  /** 网页搜索模式（缺省回退到 patch 配置或默认 `'mcp'`）。 */
  searchMode?: MagpieSearchMode
  /** `'model'` 搜索模式下选定的 Magpie 模型 ID。 */
  searchModel?: string
  /** `'model'` 搜索模式下单次请求最大搜索次数（正整数）。 */
  searchMaxUses?: number
  /**
   * Whether to check Magpie's Library for skill updates when DSH starts.
   * Absent reads as `false`: the startup sync is opt-in, so a user who never
   * asked for it is never surprised by files appearing in their skills folder.
   */
  skillsAutoCheck?: boolean
  /**
   * Skill directory mode: `'dsh'` writes `$DSH_HOME/skills`, `'agents'` writes
   * the shared global skill folder (`$DSH_AGENTS_HOME/skills` or
   * `~/.agents/skills`). Absent reads as `'dsh'`.
   */
  skillsDirMode?: SkillsDirMode
  /**
   * Set once the `hiddenModels` (blacklist) document has been converted to
   * `enabledModels`. Its presence stops the migration from running twice — a
   * second run would read an already-allowlisted document as if it were a
   * blacklist and invert it into nonsense.
   */
  migratedFromHiddenModels?: true
}

export interface EffectiveEndpoint {
  baseUrl: string
  apiKey: string
}

/** 网页搜索配置解析结果（页面保存值优先于 patch 配置）。 */
export interface EffectiveSearchSettings {
  mode: MagpieSearchMode
  model: string
  maxUses: number
}

/**
 * One MCP server's live status, flattened from `ctx.mcpManager.list()` and the
 * mcp-client connection states into the few cases the settings page renders.
 * `unknown` covers a composition whose manager reports a shape this plugin does
 * not know — the page then shows a neutral line instead of a wrong "connected".
 */
export interface McpServerStatusView {
  state: 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'disabled' | 'unknown'
  /** Registered tool count while connected. */
  toolCount?: number
  /** Diagnostic text for a reconnecting/failed instance. */
  lastError?: string
}

/**
 * What the settings page is allowed to see. The credential never travels to
 * the browser: the page only learns whether one is stored, so a page that
 * loads (or reloads) cannot leak it through the DOM, devtools, or an XSS in
 * the host UI.
 */
export interface MagpieSettingsView {
  baseUrl: string
  hasApiKey: boolean
  hasWebKey: boolean
  enabledModels?: string[]
  inheritedModels: boolean
  /** Whether the composer's routing icon shows (absent reads as true). */
  showComposerIcon: boolean
  /** 是否已将 Magpie MCP 工具接入 DSH（`ctx.tools`）。 */
  mcpEnabled: boolean
  /** 当前 DSH 环境是否加载了 `ctx.tools`（可注册工具）。 */
  mcpAvailable: boolean
  /** 是否已注册至少一个 Magpie 工具（已勾选、已配置且已拉到工具清单）。 */
  mcpRegistered: boolean
  /** 当前暴露方式：直连、插件按需，或透传 Magpie 自己的按需对。 */
  mcpMode?: 'direct' | 'on-demand' | 'passthrough'
  /** 实际使用的 Hub 地址：`agent`（本地，Magpie 按需）或 `all`（全应用）。 */
  mcpAddress?: 'agent' | 'all'
  /** Hub 当前列出的工具数（决定是否进入按需模式）。 */
  mcpHubToolCount?: number
  /** 已注册到 DSH 的工具数（按需模式下为 2）。 */
  mcpRegisteredCount?: number
  /** Magpie MCP 工具集当前状态（未注册时省略）。 */
  mcpStatus?: McpServerStatusView
  /** 启用但工具清单拉取失败时的错误文本（供设置页显示）。 */
  mcpError?: string
  /** 是否隐藏 Magpie MCP Hub 的 get_skill 工具（改用 DSH 本地 skill 工具）。 */
  mcpHideGetSkill: boolean
  /** 当前生效的网页搜索模式。 */
  searchMode: MagpieSearchMode
  /** 当前生效的搜索模型 ID（`model` 模式下使用）。 */
  searchModel: string
  /** 当前生效的单次最大搜索次数。 */
  searchMaxUses: number
  /** 是否在启动 DSH 时检查并同步 Magpie 资源库的技能更新（默认关闭）。 */
  skillsAutoCheck: boolean
  /** 技能同步实际写入的目录（按保存目录模式解析；`MAGPIE_SKILLS_DIRS` 优先）。 */
  skillsDirs: string[]
  /** 已保存的目录模式（`'dsh'` 或 `'agents'`）。 */
  skillsDirMode: SkillsDirMode
  /** 目录来源：环境变量 `MAGPIE_SKILLS_DIRS` 覆盖，或按设置解析。 */
  skillsDirSource: 'env' | 'setting'
  /** DSH 的 `web.searchProvider` 当前是否已切换为本插件。 */
  searchActive: boolean
  /** 本插件注册到 DSH `ctx.web` 的 provider id。 */
  searchProviderId: string
  /** 当前 DSH 环境是否加载了 `ctx.web` 并成功注册了搜索提供方。 */
  searchRegistered: boolean
  /** 当前 DSH 环境是否支持通过设置页一键修改 `web.searchProvider`。 */
  searchSwitchable: boolean
  /** DSH 当前生效的 `web.searchProvider`（未设置即自动选择时省略）。 */
  activeSearchProvider?: string
}

export const SETTINGS_FILE = 'settings.json'

export function defaultSettingsPath(dataDir: string): string {
  return join(dataDir, SETTINGS_FILE)
}

/**
 * Normalize an API base URL: must be http(s), no trailing slash, path kept.
 *
 * The path is load-bearing, not a mistake to be trimmed: the gateway versions
 * its API (`/v1`, and later `/v2`, `/v3`), so this value *is* the prefix every
 * request is built on. The plugin appends only the resource (`/models`,
 * `/chat/completions`), never a version of its own — an origin-only value
 * would make a future `/v2` unreachable.
 */
export function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('dsh-magpie-connect: baseUrl must be a non-empty http(s) URL')
  const trimmed = raw.trim()
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(`dsh-magpie-connect: baseUrl is not a valid URL: ${trimmed}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`dsh-magpie-connect: baseUrl must use http(s): ${trimmed}`)
  }
  // Query and fragment are never part of a base URL and would corrupt every
  // appended path; drop them rather than storing a value the wire ignores.
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** Normalize an enabled-model allowlist: strings only, deduped, order kept. */
export function normalizeEnabledModels(raw: unknown): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('dsh-magpie-connect: enabledModels must be an array of model ids')
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') throw new Error('dsh-magpie-connect: enabledModels must be an array of model ids')
    const id = entry.trim()
    if (id !== '' && !out.includes(id)) out.push(id)
  }
  return out
}

/** 规范化网页搜索模式，仅接受 `'mcp'` 或 `'model'`。 */
export function normalizeSearchMode(raw: unknown): MagpieSearchMode {
  if (raw === 'mcp' || raw === 'model') return raw
  throw new Error('dsh-magpie-connect: searchMode must be "mcp" or "model"')
}

/** 规范化单次搜索最大工具调用次数（正整数，限制在 1..20）。 */
export function normalizeSearchMaxUses(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 20) {
    throw new Error('dsh-magpie-connect: searchMaxUses must be an integer between 1 and 20')
  }
  return raw
}

/** 规范化技能保存目录模式，仅接受当前支持的模式。 */
export function normalizeSkillsDirMode(raw: unknown): SkillsDirMode {
  if (typeof raw === 'string' && (SKILLS_DIR_MODES as readonly string[]).includes(raw)) {
    return raw as SkillsDirMode
  }
  throw new Error(`dsh-magpie-connect: skillsDirMode must be one of ${SKILLS_DIR_MODES.map((mode) => JSON.stringify(mode)).join(', ')}`)
}

/** Validate + normalize a page payload (full or partial). Unknown keys are dropped. */
export function normalizePageSettings(raw: unknown): MagpiePageSettings {
  if (!raw || typeof raw !== 'object') throw new Error('dsh-magpie-connect: settings payload must be an object')
  const record = raw as Record<string, unknown>
  const out: MagpiePageSettings = {}
  if (record.baseUrl !== undefined) out.baseUrl = normalizeBaseUrl(record.baseUrl)
  if (record.apiKey !== undefined) {
    if (typeof record.apiKey !== 'string' || record.apiKey.trim() === '') {
      throw new Error('dsh-magpie-connect: apiKey is required and must not be empty')
    }
    // Surrounding whitespace is always a paste artifact in Bearer keys.
    out.apiKey = record.apiKey.trim()
  }
  if (record.webKey !== undefined) {
    if (typeof record.webKey !== 'string' || record.webKey.trim() === '') {
      throw new Error('dsh-magpie-connect: webKey must be a non-empty string when supplied')
    }
    out.webKey = record.webKey.trim()
  }
  // An explicit null restores inheritance. Omission on a partial save leaves
  // the existing allowlist alone, including on a connection-only save.
  if (Object.hasOwn(record, 'enabledModels')) {
    out.enabledModels = record.enabledModels == null ? undefined : normalizeEnabledModels(record.enabledModels)
  }
  if (record.showComposerIcon !== undefined) {
    if (typeof record.showComposerIcon !== 'boolean') {
      throw new Error('dsh-magpie-connect: showComposerIcon must be a boolean')
    }
    out.showComposerIcon = record.showComposerIcon
  }
  if (record.mcpEnabled !== undefined) {
    if (typeof record.mcpEnabled !== 'boolean') {
      throw new Error('dsh-magpie-connect: mcpEnabled must be a boolean')
    }
    out.mcpEnabled = record.mcpEnabled
  }
  if (record.mcpHideGetSkill !== undefined) {
    if (typeof record.mcpHideGetSkill !== 'boolean') {
      throw new Error('dsh-magpie-connect: mcpHideGetSkill must be a boolean')
    }
    out.mcpHideGetSkill = record.mcpHideGetSkill
  }
  if (record.searchMode !== undefined) out.searchMode = normalizeSearchMode(record.searchMode)
  if (record.searchModel !== undefined) {
    if (typeof record.searchModel !== 'string') {
      throw new Error('dsh-magpie-connect: searchModel must be a string')
    }
    out.searchModel = record.searchModel.trim()
  }
  if (record.searchMaxUses !== undefined) out.searchMaxUses = normalizeSearchMaxUses(record.searchMaxUses)
  if (record.skillsAutoCheck !== undefined) {
    if (typeof record.skillsAutoCheck !== 'boolean') {
      throw new Error('dsh-magpie-connect: skillsAutoCheck must be a boolean')
    }
    out.skillsAutoCheck = record.skillsAutoCheck
  }
  if (record.skillsDirMode !== undefined) out.skillsDirMode = normalizeSkillsDirMode(record.skillsDirMode)
  if (record.migratedFromHiddenModels === true) out.migratedFromHiddenModels = true
  return out
}

/** Deep copy so a caller cannot mutate the store through a returned object. */
function cloneSettings(source: MagpiePageSettings): MagpiePageSettings {
  return {
    ...source,
    ...(source.enabledModels === undefined ? {} : { enabledModels: [...source.enabledModels] }),
  }
}

/**
 * One-time conversion from the old blacklist document to the allowlist.
 *
 * The legacy file stored `hiddenModels` (ids to *exclude*). The new shape stores
 * `enabledModels` (ids to *include*), so the two are not interchangeable: an
 * unconverted file would be read as "offer exactly the models I had hidden",
 * which is the precise inverse of what the user asked for.
 *
 * `known` is the ids the picker would have offered under the old rules — the
 * gateway directory (live, else cached, else the built-in snapshot) minus the
 * hidden set. The conversion can only be computed from it, so the caller passes
 * whatever directory it has; when nothing is known yet (unconfigured, cold
 * cache), `enabledModels` is left absent, which means "inherit everything" —
 * the only reading that cannot silently drop models the user can still use.
 *
 * The marker `migratedFromHiddenModels` is written even when the list could not
 * be computed: the blacklist is gone either way, and re-running the conversion
 * later would invert an already-converted document.
 * @param raw - the parsed settings document.
 * @param known - ids the old rules would have offered, or `undefined` when unknown.
 * @returns the converted document and whether anything changed.
 */
export function migrateLegacySettings(
  raw: unknown,
  known?: readonly string[],
): { settings: MagpiePageSettings; migrated: boolean } {
  if (!raw || typeof raw !== 'object') return { settings: {}, migrated: false }
  const record = raw as Record<string, unknown>
  const legacy = record.hiddenModels
  if (record.migratedFromHiddenModels === true || !Array.isArray(legacy)) {
    return { settings: normalizePageSettings(raw), migrated: false }
  }
  const hidden = new Set(legacy.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter((entry) => entry !== ''))
  const base: Record<string, unknown> = { ...record, migratedFromHiddenModels: true }
  delete base.hiddenModels
  if (known !== undefined) base.enabledModels = known.filter((id) => !hidden.has(id))
  const settings = normalizePageSettings(base)
  return { settings, migrated: true }
}

/**
 * Merge patch config with page settings: page wins per-field, but only for
 * fields it actually saved (absent page fields fall back to patch/defaults).
 */
export function resolveEffectiveEndpoint(
  patch: { baseUrl: string; apiKey: string },
  page: MagpiePageSettings,
): EffectiveEndpoint {
  return {
    baseUrl: page.baseUrl ?? patch.baseUrl,
    apiKey: page.apiKey ?? patch.apiKey,
  }
}

/** 按字段合并搜索配置：设置页保存值优先于 patch 配置与默认值。 */
export function resolveEffectiveSearchSettings(
  patch: EffectiveSearchSettings,
  page: MagpiePageSettings,
): EffectiveSearchSettings {
  return {
    mode: page.searchMode ?? patch.mode,
    model: page.searchModel ?? patch.model,
    maxUses: page.searchMaxUses ?? patch.maxUses,
  }
}

/** Fully configured only when both URL and key are present. Either missing gates everything. */
export function isConfigured(endpoint: EffectiveEndpoint): boolean {
  return endpoint.baseUrl !== '' && endpoint.apiKey !== ''
}

/** A saved credential belongs to its gateway, including the scheme and port. */
export function sameGateway(a: string, b: string): boolean {
  return !!a && !!b && new URL(a).origin === new URL(b).origin
}

// Overlapping plugin generations may briefly own the same file. Keep only a
// completion barrier here, never the candidate or the return value of a save.
const fileWrites = new Map<string | SettingsStore, Promise<void>>()

/** In-memory settings with file persistence. Synchronous reads for the hot path. */
export class SettingsStore {
  #path?: string
  /**
   * Pre-0.5 settings file (`~/.dsh-magpie-connect/settings.json`), or
   * `undefined` when no read-through-and-migrate is wanted (an explicit
   * `dataDir` means the user owns the path — never fall back, never delete).
   *
   * Read-only until the first successful write: settings are only moved to the
   * new location when the user saves something, so an upgrade that changes no
   * setting touches no file at all.
   */
  #legacyPath?: string
  /** True while the live state came from {@link #legacyPath}, not {@link #path}. */
  #legacySource = false
  /**
   * Set when the settings file exists but could not be read/parsed at startup.
   * Blocks a partial save (e.g. the model-list autosave that posts only
   * `enabledModels`) from writing the empty in-memory state over a file whose
   * credentials we simply failed to load — that is how a key silently vanished.
   */
  #loadFailed = false
  #settings: MagpiePageSettings = {}
  #legacyHidden?: string[]
  #listeners = new Set<() => void>()
  /**
   * Whether the state directory is the plugin's own (`$DSH_HOME/storages/…`),
   * in which case its permissions are tightened to `0700`. An explicit
   * `dataDir` belongs to the user, so it is never chmod-ed behind their back.
   * The settings file itself is repaired to `0600` either way: it holds a
   * credential.
   */
  #privateDir: boolean

  constructor(options: { path?: string; legacyPath?: string; privateDir?: boolean } = {}) {
    this.#path = options.path
    this.#legacyPath = options.legacyPath
    this.#privateDir = options.privateDir ?? false
  }

  /**
   * Tighten permissions on a file this store owns, best-effort.
   *
   * Never throws: the file may live on a read-only mount, a non-POSIX
   * filesystem, or a platform where `chmod` is a no-op. A permission repair
   * must never make otherwise-readable settings unreadable.
   */
  async #chmodQuietly(path: string, mode: number): Promise<void> {
    await chmod(path, mode).catch(() => {})
  }

  /**
   * Read one settings file, distinguishing "absent" from "unreadable".
   *
   * Returns the raw parsed document (`raw`) untouched so the legacy
   * `hiddenModels` conversion can still see that field; validation happens in
   * {@link read}. `exists: true` with `raw: undefined` means the file is there
   * but could not be read or parsed — callers must not mistake that for "no
   * configuration", or a later save would persist the blank state over a
   * perfectly good file.
   * @param path - file to read; `undefined` yields `{ exists: false }`.
   */
  async #readFile(path?: string): Promise<{ exists: boolean; raw?: unknown; error?: unknown }> {
    if (!path) return { exists: false }
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false }
      return { exists: true, error }
    }
    // Repair a pre-existing credential file (old versions wrote it with the
    // process umask). Best-effort: never turn a readable file into an error.
    await this.#chmodQuietly(path, 0o600)
    if (this.#privateDir) await this.#chmodQuietly(dirname(path), 0o700)
    try {
      return { exists: true, raw: JSON.parse(text) as unknown }
    } catch (error) {
      return { exists: true, error }
    }
  }

  /**
   * Locate the document to use: new location first, then the pre-0.5 file.
   *
   * A file that exists but is unreadable is returned as-is (`exists: true`,
   * `raw: undefined`) so callers can flag it instead of mistaking it for
   * "no configuration". A present-but-corrupt NEW file is authoritative and
   * does not fall back to the legacy one — that could resurrect stale
   * credentials over a deliberately replaced file.
   */
  async #resolveRaw(): Promise<{ exists: boolean; raw?: unknown; error?: unknown }> {
    const fromNew = await this.#readFile(this.#path)
    if (fromNew.raw !== undefined) return fromNew
    if (fromNew.exists) return fromNew
    const fromOld = await this.#readFile(this.#legacyPath)
    if (fromOld.raw !== undefined) {
      this.#legacySource = true
      return fromOld
    }
    return fromOld
  }

  /**
   * Read and normalize the persisted document without touching memory or disk.
   *
   * New location first; when it is absent, fall back **read-only** to the
   * pre-0.5 file so an upgrade shows the user's saved endpoint immediately.
   *
   * A file that is *present but unreadable* is NOT treated as "no
   * configuration": it sets {@link #loadFailed} (blocking a later partial save
   * from overwriting it with the blank state) and still returns `{}` so callers
   * have something to render.
   */
  async read(): Promise<MagpiePageSettings> {
    const resolved = await this.#resolveRaw()
    if (resolved.raw !== undefined) {
      try {
        return normalizePageSettings(resolved.raw)
      } catch {
        this.#loadFailed = true
        return {}
      }
    }
    if (resolved.exists) this.#loadFailed = true
    return {}
  }

  /**
   * Load persisted settings, running the one-time `hiddenModels` ->
   * `enabledModels` conversion.
   *
   * The rewrite is attempted at startup rather than lazily so the file on disk
   * matches what the running process believes; a failed write is not fatal
   * (the in-memory result is still correct), and the migration marker makes a
   * retry idempotent.
   * @param known - ids the old blacklist rules would have offered, used to
   *   compute the allowlist; omitted when the directory is not known yet.
   */
  async load(known?: readonly string[]): Promise<MagpiePageSettings> {
    if (!this.#path) return this.get()
    // Use the RAW document, not the normalized one: the legacy `hiddenModels`
    // conversion needs the field `normalizePageSettings` would drop.
    const resolved = await this.#resolveRaw()
    if (resolved.raw === undefined) {
      if (resolved.exists) this.#loadFailed = true
      this.#settings = {}
      return this.get()
    }
    const { settings, migrated } = migrateLegacySettings(resolved.raw, known)
    this.#settings = settings
    if (migrated) await this.persist().catch(() => {})
    return this.get()
  }

  /** Load once before accepting requests. An unreadable file is retryable and
   * must never open the editor with the defaults of a different account. */
  async initialize(): Promise<void> {
    await this.#serialize(async () => {
      const { raw, exists } = await this.#resolveRaw()
      let settings: MagpiePageSettings
      try {
        if (Array.isArray(raw)) throw new Error('Invalid settings document')
        settings = exists ? normalizePageSettings(raw) : {}
      } catch {
        this.#loadFailed = true
        throw new Error('dsh-magpie-connect: settings file was unreadable')
      }
      this.#loadFailed = false
      this.replace(settings)
      const hidden = (raw as { hiddenModels?: unknown } | undefined)?.hiddenModels
      if (Array.isArray(hidden) && !settings.migratedFromHiddenModels && settings.enabledModels === undefined) {
        this.#legacyHidden = hidden.filter((id): id is string => typeof id === 'string')
      }
    })
  }

  /** Any intervening write drops the migration. Never replay startup settings. */
  async finishMigration(known: readonly string[], active: () => boolean): Promise<void> {
    await this.#serialize(async () => {
      if (!active() || !this.#legacyHidden) return
      const next = migrateLegacySettings({ ...this.#settings, hiddenModels: this.#legacyHidden }, known).settings
      await this.#writeNow(next, () => { if (!active()) throw new Error('Inactive settings generation') })
      this.replace(next)
    })
  }

  /** Adopt a supplied document (legacy standalone store API). */
  async hydrate(raw: MagpiePageSettings, known?: readonly string[]): Promise<MagpiePageSettings> {
    const { settings, migrated } = migrateLegacySettings(raw, known)
    this.#settings = settings
    if (migrated) await this.persist().catch(() => {})
    this.#emit()
    return this.get()
  }

  get(): MagpiePageSettings {
    return cloneSettings(this.#settings)
  }

  /** Merge a partial payload, persist, and notify listeners. */
  async save(partial: unknown, check?: () => void, patch?: EffectiveEndpoint): Promise<MagpiePageSettings> {
    const normalized = normalizePageSettings(partial)
    return this.#serialize(async () => {
      check?.()
      if (this.#loadFailed && (normalized.baseUrl === undefined || normalized.apiKey === undefined)) {
        throw new Error('dsh-magpie-connect: settings file was unreadable; refusing a partial save')
      }
      const next = { ...this.#settings, ...normalized }
      // Check inside the write queue: an earlier page may just have changed
      // the connection. Never inherit a credential from a different gateway.
      if (patch && normalized.baseUrl !== undefined) {
        const previous = resolveEffectiveEndpoint(patch, this.#settings)
        if (!sameGateway(previous.baseUrl, normalized.baseUrl)) {
          if (previous.apiKey && !normalized.apiKey) throw new Error('Enter the API key for the new gateway.')
          if (!normalized.webKey) delete next.webKey
        }
      }
      await this.#writeNow(next, check)
      this.#loadFailed = false
      this.replace(next)
      return this.get()
    })
  }

  /** Replace the whole document (used at startup after load). */
  replace(next: MagpiePageSettings): void {
    this.#legacyHidden = undefined
    this.#settings = cloneSettings(next)
    this.#emit()
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const key = this.#path ?? this
    const result = (fileWrites.get(key) ?? Promise.resolve()).then(task)
    const done = result.then(() => {}, () => {})
    fileWrites.set(key, done)
    void done.then(() => { if (fileWrites.get(key) === done) fileWrites.delete(key) })
    return result
  }

  async persist(): Promise<void> {
    await this.#serialize(() => this.#writeNow(this.#settings))
  }

  /**
   * Write the current state to {@link #path} atomically, then clean up the
   * pre-0.5 file if this generation had read from it.
   *
   * The temp file is a random-suffixed sibling opened with `wx` and renamed
   * over the target — no `rm` beforehand (that opened a window where the file
   * did not exist and a concurrent read saw an empty document), and a random
   * suffix so two generations in one process cannot share a temp name.
   */
  async #writeNow(candidate: MagpiePageSettings, check?: () => void): Promise<void> {
    const target = this.#path
    if (!target) return
    const dir = dirname(target)
    await mkdir(dir, { recursive: true, ...(this.#privateDir ? { mode: 0o700 } : {}) })
    if (this.#privateDir) await this.#chmodQuietly(dir, 0o700)
    const tmp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await writeFile(tmp, JSON.stringify(candidate, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      check?.()
      await rename(tmp, target)
    } finally {
      await rm(tmp, { force: true }).catch(() => {})
    }
    // The new file is durable now; only then drop the legacy one. A failed
    // delete is harmless (the new file is authoritative) and is retried on the
    // next save because `#legacySource` stays true.
    if (this.#legacySource && this.#legacyPath) {
      await rm(this.#legacyPath, { force: true })
        .then(() => {
          this.#legacySource = false
        })
        .catch(() => {
          // keep #legacySource so a later save retries the cleanup
        })
    }
  }

  #emit(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      } catch {
        // listeners must never break the save path
      }
    }
  }
}
