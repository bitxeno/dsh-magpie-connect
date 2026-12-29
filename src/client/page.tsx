import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import { NS, text, useLocaleRevision } from './i18n.ts'
import { ModelListEditor, type CandidateRow, type ModelRow } from './model-list.tsx'
import { createModelPoller, createSettingsWrites } from './settings-session.ts'
import { SETTINGS_API, settingsCache } from './settings-cache.ts'
import type { MagpieSearchMode, MagpieSettingsView, McpServerStatusView, SkillsDirMode } from '../settings.ts'
import type { SkillsKeptEntry, SkillsSyncResult } from '../skills-sync.ts'

/** 「测试 MCP」路由（与 Host 侧 MCP_TEST_API 一致）。 */
const MCP_TEST_API = '/api/magpie-mcp-test'
/** 技能同步路由（与 Host 侧 SKILLS_SYNC_API 一致）。 */
const SKILLS_SYNC_API = '/api/magpie-skills-sync'

export const PLUGIN_VERSION: string = __PLUGIN_VERSION__

/** 搜索模型下拉框中触发手动输入自定义模型 ID 的哨兵值。 */
const CUSTOM_SEARCH_MODEL = '__custom__'

export type { ModelRow }

/** Where the GitHub mark points: the plugin's public repository. */
const REPO_URL = 'https://github.com/bitxeno/dsh-magpie-connect'

const css: Record<string, Record<string, string | number>> = {
  section: { display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 780, paddingBottom: 32 },
  /**
   * Title row: brand block (title + version, then the intro) on the left, the
   * GitHub action pinned right. Sits where the bare `<h2>` used to, so the rest
   * of the page keeps its spacing.
   */
  header: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, margin: 0 },
  brand: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
  heading: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
  title: { margin: 0, fontSize: 22, lineHeight: '30px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
  version: { fontSize: 11, lineHeight: '16px', fontWeight: 500, letterSpacing: 0, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: 'var(--dsw-alias-label-tertiary)' },
  actions: { display: 'flex', alignItems: 'center', gap: 8, flex: 'none' },
  iconLink: {
    display: 'inline-grid',
    placeItems: 'center',
    width: 30,
    height: 30,
    padding: 0,
    boxSizing: 'border-box',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 8,
    color: 'var(--dsw-alias-label-secondary)',
    background: 'var(--dsw-alias-bg-layer-1)',
    textDecoration: 'none',
    cursor: 'pointer',
  },
  intro: { margin: 0, fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-secondary)' },
  card: { display: 'flex', flexDirection: 'column', gap: 14, padding: 18, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 12, background: 'var(--dsw-alias-bg-layer-1)' },
  cardTitle: { margin: 0, fontSize: 15, lineHeight: '22px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
  row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  field: { display: 'flex', flexDirection: 'column', gap: 8 },
  label: { fontSize: 13, fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' },
  select: {
    width: '100%',
    height: 36,
    padding: '0 10px',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 8,
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
    fontSize: 13,
    lineHeight: '20px',
    boxSizing: 'border-box',
  },
  hint: { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary)' },
  error: { margin: 0, whiteSpace: 'pre-wrap', color: 'var(--dsw-alias-label-error, var(--dsw-alias-state-danger-label))' },
  ok: { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-state-success-label, var(--dsw-alias-label-primary))' },
  switchRow: { display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer' },
  switchBox: { width: 16, height: 16, margin: '2px 0 0', accentColor: 'var(--dsw-alias-brand-primary, #4c6ef5)', cursor: 'pointer', flex: 'none' },
  switchText: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
  switchLabel: { fontSize: 14, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)' },
  switchHint: { fontSize: 12, lineHeight: '17px', color: 'var(--dsw-alias-label-tertiary)' },
  collapseHead: { display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: 0, border: 0, background: 'transparent', cursor: 'pointer', textAlign: 'left' },
  /** Status + chevron grouped at the right edge, so a card without a status still pins its chevron. */
  collapseMeta: { display: 'inline-flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flex: 'none' },
  collapseStatus: { fontSize: 12, lineHeight: '17px', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-tertiary)' },
  collapseStatusOn: { color: 'var(--dsw-alias-state-success-label, var(--dsw-alias-label-secondary))' },
  collapseChevron: { flex: 'none', color: 'var(--dsw-alias-label-tertiary)', transition: 'transform 0.16s', display: 'inline-flex' },
  collapseChevronOpen: { transform: 'rotate(180deg)' },
  collapseBody: { display: 'flex', flexDirection: 'column', gap: 14 },
}

interface Envelope {
  ok: boolean
  value?: unknown
  error?: string
}

/**
 * Client cap for one settings request. Without it a gateway probe that never
 * answers leaves the card stuck in "Saving…"/"Testing…" with every control
 * disabled — the state the page showed while the POST route was missing.
 */
const REQUEST_TIMEOUT_MS = 30_000

async function request(path: string, method = 'GET', body?: unknown, options: {
  revision?: string; account?: string; signal?: AbortSignal; timeoutMs?: number
} = {}): Promise<unknown> {
  const { revision, account, signal, timeoutMs = REQUEST_TIMEOUT_MS } = options
  signal?.throwIfAborted()
  if (method === 'POST' && (path === SETTINGS_API || path === '/api/magpie-discover')) settingsCache.clear()
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(revision !== undefined ? { 'x-magpie-models-revision': revision } : {}),
        ...(account !== undefined ? { 'x-magpie-account': account } : {}),
      },
      cache: 'no-store',
      signal: controller.signal,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  } catch (cause) {
    // A 404 body from an unregistered route is a real answer, so this branch
    // is network-level or an abort — report it rather than hanging.
    throw new Error(cause instanceof Error && cause.name === 'AbortError' ? text('requestTimeout') : String(cause))
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
  if (response.status === 409) throw new Error(text('accountChanged'))
  let payload: Envelope
  try {
    payload = (await response.json()) as Envelope
  } catch {
    throw new Error(text('requestFailed', { status: response.status }))
  }
  if (!response.ok || payload?.ok !== true) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : text('requestFailed', { status: response.status }))
  }
  return payload.value
}

/** Props of {@link CollapsibleCard}. */
interface CollapsibleCardProps {
  /** Card heading; the only thing visible while collapsed. */
  title: string
  /** Short state summary left of the chevron, visible whether open or collapsed. */
  status?: string
  /** Tint the status as active; off/unset/unavailable stay muted. */
  statusOn?: boolean
  open: boolean
  onToggle: () => void
  /** Card content; unmounted rather than hidden while collapsed. */
  children: unknown
}

/**
 * A settings card whose body folds away behind its title row.
 *
 * Secondary cards start collapsed so the page opens on the controls that
 * matter first. The whole title row is a `<button>` (keyboard reachable) and
 * carries `aria-expanded`, so the state is not conveyed by the chevron alone;
 * the body is unmounted rather than visually hidden, so a collapsed card
 * cannot hold focus or be read by a screen reader.
 */
function CollapsibleCard({ title, status, statusOn, open, onToggle, children }: CollapsibleCardProps): unknown {
  return (
    <div style={{ ...css.card, gap: open ? 14 : 0 }}>
      <button type="button" aria-expanded={open} onClick={onToggle} style={css.collapseHead}>
        <h3 style={css.cardTitle}>{title}</h3>
        <span style={css.collapseMeta}>
          {status === undefined ? null : (
            <span style={{ ...css.collapseStatus, ...(statusOn === true ? css.collapseStatusOn : {}) }}>{status}</span>
          )}
          <span style={{ ...css.collapseChevron, ...(open ? css.collapseChevronOpen : {}) }} aria-hidden="true">
            <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" focusable="false">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </span>
        </span>
      </button>
      {open ? <div style={css.collapseBody}>{children}</div> : null}
    </div>
  )
}

let connectionGeneration = 0
let connectionWrites = createSettingsWrites()
const listeners = new Set<() => void>()
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** A reconnect can switch profiles. Drop even an open form and its drafts. */
export function resetSettingsPage(): void {
  connectionWrites.cancel()
  connectionWrites = createSettingsWrites()
  settingsCache.clear()
  connectionGeneration += 1
  for (const listener of listeners) listener()
}

export function MagpieSettings(): unknown {
  const generation = useSyncExternalStore(subscribe, () => connectionGeneration)
  const first = useRef(generation)
  return <SettingsForm key={generation} reconnected={generation !== first.current} />
}

function SettingsForm({ reconnected }: { reconnected: boolean }): unknown {
  useLocaleRevision()
  const [writes] = useState(() => connectionWrites)
  const account = useRef<string | undefined>(undefined)
  const active = useRef(false)
  const modelEdit = useRef(0)
  const [attempt, setAttempt] = useState(0)
  const [savedUrl, setSavedUrl] = useState('')
  const [refreshState, setRefreshState] = useState<'pending' | 'ready' | 'failed'>('ready')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [webKey, setWebKey] = useState('')
  /** Secrets remain server-side; the page only learns whether each exists. */
  const [hasApiKey, setHasApiKey] = useState(false)
  const [hasWebKey, setHasWebKey] = useState(false)
  /** `undefined` = inherit the gateway directory; an array = exactly those ids. */
  const [enabled, setEnabled] = useState<string[] | undefined>(undefined)
  const [models, setModels] = useState<ModelRow[]>([])
  const [busy, setBusy] = useState<'idle' | 'saving' | 'testing'>('idle')
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [modelsStatus, setModelsStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [modelsError, setModelsError] = useState<string | undefined>(undefined)
  const [loaded, setLoaded] = useState(false)
  /** Whether the composer's routing icon shows; the switch writes through immediately. */
  const [showComposerIcon, setShowComposerIcon] = useState(true)
  const [iconStatus, setIconStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [iconError, setIconError] = useState<string | undefined>(undefined)
  const [webKeyStatus, setWebKeyStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [webKeyError, setWebKeyError] = useState<string | undefined>(undefined)
  /** The interface card is secondary; keep the settings page's core controls first. */
  const [enhancementsOpen, setEnhancementsOpen] = useState(false)
  /** 网页搜索同样是可选功能，默认收缩，让连接配置与模型列表先被看到。 */
  const [searchOpen, setSearchOpen] = useState(false)
  /** MCP 服务默认关闭且默认收缩——不勾选保存就绝不启动。 */
  const [mcpOpen, setMcpOpen] = useState(false)
  const [mcpEnabled, setMcpEnabled] = useState(false)
  const [mcpAvailable, setMcpAvailable] = useState(false)
  const [mcpRegistered, setMcpRegistered] = useState(false)
  const [mcpStatus, setMcpStatus] = useState<McpServerStatusView | undefined>(undefined)
  const [mcpMode, setMcpMode] = useState<'direct' | 'on-demand' | 'passthrough' | undefined>(undefined)
  const [mcpAddress, setMcpAddress] = useState<'agent' | 'all' | undefined>(undefined)
  const [mcpHubToolCount, setMcpHubToolCount] = useState<number | undefined>(undefined)
  const [mcpRegisteredCount, setMcpRegisteredCount] = useState<number | undefined>(undefined)
  const [mcpServerError, setMcpServerError] = useState<string | undefined>(undefined)
  const [mcpBusy, setMcpBusy] = useState(false)
  const [mcpHideGetSkill, setMcpHideGetSkill] = useState(false)
  const [mcpSavingHide, setMcpSavingHide] = useState(false)
  const [mcpNotice, setMcpNotice] = useState<string | undefined>(undefined)
  const [mcpError, setMcpError] = useState<string | undefined>(undefined)
  /** 「测试 MCP」按钮的状态与结果（对 Hub 做一次 initialize+tools/list 探测）。 */
  const [mcpTestBusy, setMcpTestBusy] = useState(false)
  const [mcpTestResult, setMcpTestResult] = useState<
    { ok: true; toolCount: number; hubOff?: boolean; toolNames: string[] } | { ok: false; error: string } | undefined
  >(undefined)
  /** 技能同步卡片状态：默认收缩，与 MCP/网页搜索等可选功能一致。 */
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [skillsAutoCheck, setSkillsAutoCheck] = useState(false)
  const [skillsDirMode, setSkillsDirMode] = useState<SkillsDirMode>('dsh')
  const [skillsDirSource, setSkillsDirSource] = useState<'env' | 'setting'>('setting')
  const [skillsDirs, setSkillsDirs] = useState<string[]>([])
  const [skillsBusy, setSkillsBusy] = useState(false)
  const [skillsSavingAuto, setSkillsSavingAuto] = useState(false)
  const [skillsSavingDir, setSkillsSavingDir] = useState(false)
  const [skillsResult, setSkillsResult] = useState<SkillsSyncResult | undefined>(undefined)
  const [skillsError, setSkillsError] = useState<string | undefined>(undefined)
  const [skillsAutoError, setSkillsAutoError] = useState<string | undefined>(undefined)
  const [skillsDirError, setSkillsDirError] = useState<string | undefined>(undefined)
  /** 网页搜索相关设置与 DSH 绑定状态。 */
  const [searchMode, setSearchMode] = useState<MagpieSearchMode>('mcp')
  const [searchModel, setSearchModel] = useState('')
  const [searchCustomModel, setSearchCustomModel] = useState(false)
  const [searchActive, setSearchActive] = useState(false)
  const [searchRegistered, setSearchRegistered] = useState(false)
  const [searchSwitchable, setSearchSwitchable] = useState(false)
  const [activeSearchProvider, setActiveSearchProvider] = useState<string | undefined>(undefined)
  const [searchBusy, setSearchBusy] = useState<'idle' | 'saving' | 'testing'>('idle')
  const [searchNotice, setSearchNotice] = useState<string | undefined>(undefined)
  const [searchError, setSearchError] = useState<string | undefined>(undefined)
  const credentialEdits = useRef(0)
  const edit = credentialEdits.current
  const owner = account.current
  const unsaved = baseUrl.trim() !== savedUrl || apiKey.trim() !== ''
  /** 用户开始编辑搜索设置后，阻止慢加载回写覆盖表单。 */
  const searchDirty = useRef(false)
  const write = (fields: object, ticket?: number) => writes.run(async signal => {
    if (!owner || owner !== account.current) throw new Error(text('accountChanged'))
    if (ticket !== undefined && ticket !== modelEdit.current) return undefined
    const result = await request(SETTINGS_API, 'POST', fields, { account: owner, signal }) as MagpieSettingsView & { account?: string }
    if (!result.account || (result.account !== owner && !('baseUrl' in fields))) throw new Error(text('accountChanged'))
    account.current = result.account
    return result
  })
  const saveFields = async (fields: object): Promise<MagpieSettingsView> => {
    const saved = await write(fields)
    if (!saved) throw new Error(text('accountChanged'))
    return saved
  }
  const [poller] = useState(() => createModelPoller(
    () => settingsCache.refresh(async (path, revision) => {
      const expected = account.current
      const reply = await request(path, 'GET', undefined, { revision, account: expected, signal: writes.signal }) as { account?: string }
      if (reply.account !== expected || expected !== account.current) throw new Error(text('accountChanged'))
      return reply
    }),
    value => setModels(value.models ?? []),
    setRefreshState,
  ))

  useEffect(() => {
    let alive = true
    active.current = true
    const load = async (): Promise<void> => {
      await writes.idle()
      if (!alive) return
      const { settings, models: listed, snapshot } = await settingsCache.load((path, revision) =>
        request(path, 'GET', undefined, { revision, signal: writes.signal }))
      if (!alive) return
      if (!settings.account || typeof settings.baseUrl !== 'string') throw new Error(text('accountChanged'))
      account.current = settings.account
      setBaseUrl(settings.baseUrl)
      setSavedUrl(settings.baseUrl)
      // The credential never comes back; only whether one exists. The input
      // stays empty and its placeholder says the saved key will be kept.
      setHasApiKey(settings.hasApiKey === true)
      setHasWebKey(settings.hasWebKey === true)
      setEnabled(settings.enabledModels)
      setShowComposerIcon(settings.showComposerIcon !== false)
      if (!searchDirty.current) {
        const mode = settings.searchMode === 'model' ? 'model' : 'mcp'
        const model = settings.searchModel ?? ''
        setSearchMode(mode)
        setSearchModel(model)
        setSearchCustomModel(false)
      }
      setSearchActive(settings.searchActive === true)
      setSearchRegistered(settings.searchRegistered === true)
      setSearchSwitchable(settings.searchSwitchable === true)
      setActiveSearchProvider(settings.activeSearchProvider)
      setMcpEnabled(settings.mcpEnabled === true)
      setMcpHideGetSkill(settings.mcpHideGetSkill === true)
      setMcpAvailable(settings.mcpAvailable === true)
      setMcpRegistered(settings.mcpRegistered === true)
      setMcpStatus(settings.mcpStatus)
      setMcpMode(settings.mcpMode)
      setMcpAddress(settings.mcpAddress)
      setMcpHubToolCount(settings.mcpHubToolCount)
      setMcpRegisteredCount(settings.mcpRegisteredCount)
      setMcpServerError(settings.mcpError)
      setSkillsAutoCheck(settings.skillsAutoCheck === true)
      setSkillsDirMode(settings.skillsDirMode === 'agents' ? 'agents' : 'dsh')
      setSkillsDirSource(settings.skillsDirSource === 'env' ? 'env' : 'setting')
      setSkillsDirs(settings.skillsDirs ?? [])
      setModels(listed)
      setLoaded(true)
      if (settings.hasApiKey) poller.watch(snapshot)
    }

    void load().catch((cause: unknown) => {
      if (!alive) return
      setError(text('loadFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
      setLoaded(false)
    })
    return () => {
      alive = false
      active.current = false
      poller.cancel()
    }
  }, [attempt])

  const canEditModels = () => loaded && active.current && !writes.signal.aborted && !!owner &&
    owner === account.current && edit === credentialEdits.current && !unsaved && busy === 'idle'
  const fetchCandidates = async (): Promise<readonly CandidateRow[]> => {
    if (!canEditModels()) throw new Error(text('saveBeforeModels'))
    const result = await request('/api/magpie-discover', 'POST', {}, { account: owner, signal: writes.signal }) as {
      account?: string; models: CandidateRow[]
    }
    if (!canEditModels() || result.account !== owner) throw new Error(text('accountChanged'))
    poller.cancel()
    setRefreshState('ready')
    setModels(result.models.map(row => ({ ...row, enabled: true, source: 'gateway' })))
    return result.models
  }

  /**
   * Commit an allowlist change and queue it. Only `enabledModels` is sent: the
   * credential fields are the Save button's business, and an autosave must not
   * quietly re-commit a URL or key the user is still editing.
   */
  const applyEnabled = (next: string[] | undefined): void => {
    if (!canEditModels()) return
    const ticket = ++modelEdit.current
    setEnabled(next)
    setNotice(undefined)
    setModelsStatus('saving')
    setModelsError(undefined)
    void write({ enabledModels: next ?? null }, ticket).then(saved => {
      if (ticket === modelEdit.current && saved) setModelsStatus('saved')
    }, (cause: unknown) => {
      if (ticket !== modelEdit.current) return
      setModelsStatus('error')
      setModelsError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  /**
   * Flip the composer icon and persist immediately (one deliberate act, like
   * the model rows' remove). The client half re-reads this setting when its
   * host page remounts, so the change lands without a restart.
   */
  const applyShowComposerIcon = (show: boolean): void => {
    setShowComposerIcon(show)
    setIconStatus('saving')
    setIconError(undefined)
    saveFields({ showComposerIcon: show }).then(
      () => setIconStatus('saved'),
      (cause: unknown) => {
        setIconStatus('error')
        setIconError(cause instanceof Error ? cause.message : String(cause))
        // The stored value did not move; read the truth back.
        setShowComposerIcon((previous) => !previous)
      },
    )
  }

  /** Save the Web Key alone; the bare save button remains for URL/API key. */
  const applyWebKey = (): void => {
    if (webKey.trim() === '') return
    setWebKeyStatus('saving')
    setWebKeyError(undefined)
    saveFields({ webKey: webKey.trim() }).then(
      (saved) => {
        setHasWebKey(saved.hasWebKey === true)
        setWebKey('')
        setWebKeyStatus('saved')
      },
      (cause: unknown) => {
        setWebKeyStatus('error')
        setWebKeyError(cause instanceof Error ? cause.message : String(cause))
      },
    )
  }

  /** 将服务端返回的最新搜索绑定状态同步到本地 state。 */
  const syncSearchState = (saved: MagpieSettingsView): void => {
    const mode = saved.searchMode === 'model' ? 'model' : 'mcp'
    const model = saved.searchModel ?? ''
    setSearchMode(mode)
    setSearchModel(model)
    setSearchActive(saved.searchActive === true)
    setSearchRegistered(saved.searchRegistered === true)
    setSearchSwitchable(saved.searchSwitchable === true)
    setActiveSearchProvider(saved.activeSearchProvider)
    syncMcpState(saved)
  }

  /** 将服务端返回的最新 MCP Hub 状态同步到本地 state。 */
  const syncMcpState = (saved: MagpieSettingsView): void => {
    setMcpEnabled(saved.mcpEnabled === true)
    setMcpHideGetSkill(saved.mcpHideGetSkill === true)
    setMcpAvailable(saved.mcpAvailable === true)
    setMcpRegistered(saved.mcpRegistered === true)
    setMcpStatus(saved.mcpStatus)
    setMcpMode(saved.mcpMode)
    setMcpAddress(saved.mcpAddress)
    setMcpHubToolCount(saved.mcpHubToolCount)
    setMcpRegisteredCount(saved.mcpRegisteredCount)
    setMcpServerError(saved.mcpError)
  }

  /**
   * 勾选/取消 MCP Hub。开启是一个明确的动作（像网页搜索开关），取消则只提交
   * `mcpEnabled:false`，不会碰地址/Key 字段。
   */
  const toggleMcpEnabled = (next: boolean): void => {
    setMcpBusy(true)
    setMcpError(undefined)
    setMcpNotice(undefined)
    saveFields({ mcpEnabled: next }).then(
      (saved) => {
        syncMcpState(saved)
        setMcpNotice(text('mcpSaved'))
      },
      (cause: unknown) => {
        setMcpError(cause instanceof Error ? cause.message : String(cause))
        // 保存失败时把开关拨回真实状态。
        setMcpEnabled((previous) => !previous)
      },
    ).finally(() => {
      setMcpBusy(false)
    })
  }

  /**
   * 隐藏/恢复 Magpie 的 get_skill 工具。只提交该字段，保存后 Host 重新拉取
   * 工具清单并重建工具集；失败时把开关拨回真实状态。
   */
  const toggleMcpHideGetSkill = (next: boolean): void => {
    setMcpHideGetSkill(next)
    setMcpSavingHide(true)
    setMcpError(undefined)
    setMcpNotice(undefined)
    saveFields({ mcpHideGetSkill: next })
      .then((saved) => {
        syncMcpState(saved)
        setMcpNotice(text('mcpHideGetSkillSaved'))
      })
      .catch((cause: unknown) => {
        setMcpHideGetSkill((previous) => !previous)
        setMcpError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        setMcpSavingHide(false)
      })
  }

  /**
   * 测试 Hub 是否可达：用当前表单（或已保存）的地址与 Key 直接在 Host 侧对
   * `/mcp/magpie/hub` 做一次 initialize + tools/list，不注册任何实例。
   */
  const testMcp = (): void => {
    setMcpTestBusy(true)
    setMcpTestResult(undefined)
    setMcpError(undefined)
    setMcpNotice(undefined)
    void (async () => {
      try {
        const result = (await request(MCP_TEST_API, 'POST', {
          baseUrl,
          ...(apiKey.trim() === '' ? {} : { apiKey }),
        }, { account: owner, signal: writes.signal })) as { ok: boolean; toolCount: number; toolNames?: string[]; hubOff?: boolean; error?: string }
        if (result.ok === true) {
          setMcpTestResult({
            ok: true,
            toolCount: result.toolCount,
            ...(result.hubOff === true ? { hubOff: true } : {}),
            toolNames: result.toolNames ?? [],
          })
        } else {
          setMcpTestResult({ ok: false, error: result.error ?? text('mcpTestFailedNoMessage') })
        }
      } catch (cause) {
        setMcpTestResult({ ok: false, error: cause instanceof Error ? cause.message : String(cause) })
      } finally {
        setMcpTestBusy(false)
      }
    })()
  }

  /** 将服务端返回的最新技能同步设置同步到本地 state。 */
  const syncSkillsState = (saved: MagpieSettingsView): void => {
    setSkillsAutoCheck(saved.skillsAutoCheck === true)
    setSkillsDirMode(saved.skillsDirMode === 'agents' ? 'agents' : 'dsh')
    setSkillsDirSource(saved.skillsDirSource === 'env' ? 'env' : 'setting')
    setSkillsDirs(saved.skillsDirs ?? [])
  }

  /**
   * 切换技能保存位置。只提交 `skillsDirMode`，不重提凭据；保存失败时
   * 把下拉框拨回切换前的模式，避免界面显示与磁盘不一致。
   */
  const changeSkillsDirMode = (next: SkillsDirMode): void => {
    const previous = skillsDirMode
    setSkillsDirMode(next)
    setSkillsSavingDir(true)
    setSkillsDirError(undefined)
    saveFields({ skillsDirMode: next })
      .then((saved) => {
        syncSkillsState(saved)
        setSkillsResult(undefined)
        setSkillsError(undefined)
      })
      .catch((cause: unknown) => {
        setSkillsDirMode(previous)
        setSkillsDirError(text('skillsDirSaveFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
      })
      .finally(() => {
        setSkillsSavingDir(false)
      })
  }

  /**
   * 单独保存「启动 DSH 时检查更新」开关。只提交这一个字段，不会误提交
   * 表单里尚未保存的地址或 Key；保存失败时把开关拨回真实状态。
   */
  const toggleSkillsAutoCheck = (next: boolean): void => {
    setSkillsSavingAuto(true)
    setSkillsAutoError(undefined)
    setSkillsError(undefined)
    saveFields({ skillsAutoCheck: next })
      .then((saved) => {
        syncSkillsState(saved)
      })
      .catch((cause: unknown) => {
        setSkillsAutoError(text('skillsAutoSaveFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
        setSkillsAutoCheck((previous) => !previous)
      })
      .finally(() => {
        setSkillsSavingAuto(false)
      })
  }

  /** 使用已保存的网关地址与 Key 立即拉取一次 Magpie 资源库技能。 */
  const syncSkillsNow = (): void => {
    setSkillsBusy(true)
    setSkillsError(undefined)
    setSkillsResult(undefined)
    void (async () => {
      try {
        const result = (await request(SKILLS_SYNC_API, 'POST', undefined, { account: owner, signal: writes.signal, timeoutMs: 60_000 })) as SkillsSyncResult
        setSkillsResult(result)
        setSkillsDirs(result.dirs ?? [])
      } catch (cause: unknown) {
        setSkillsError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setSkillsBusy(false)
      }
    })()
  }

  const keptNames = (result: SkillsSyncResult, reason: SkillsKeptEntry['reason']): string[] => {
    const seen: string[] = []
    for (const entry of result.kept) {
      if (entry.reason !== reason) continue
      const label = entry.reason === 'other-source' && entry.from !== undefined ? `${entry.name} (${entry.from})` : entry.name
      if (!seen.includes(label)) seen.push(label)
    }
    return seen
  }
  const toggleSearchActive = (nextActive: boolean): void => {
    setSearchBusy('saving')
    setSearchError(undefined)
    setSearchNotice(undefined)
    const payload = nextActive
      ? { searchMode, searchModel: searchModel.trim(), searchActive: true }
      : { searchActive: false }
    saveFields(payload).then(
      (saved) => {
        searchDirty.current = false
        syncSearchState(saved)
        setSearchNotice(text(nextActive ? 'webSearchSwitchedOn' : 'webSearchSwitchedOff'))
      },
      (cause: unknown) => {
        setSearchError(text('webSearchFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
      },
    ).finally(() => {
      setSearchBusy('idle')
    })
  }

  /** 单独保存网页搜索模式与模型。 */
  const commitSearchSettings = (): void => {
    setSearchBusy('saving')
    setSearchError(undefined)
    setSearchNotice(undefined)
    saveFields({ searchMode, searchModel: searchModel.trim() }).then(
      (saved) => {
        searchDirty.current = false
        syncSearchState(saved)
        setSearchNotice(text('webSearchSaved'))
      },
      (cause: unknown) => {
        setSearchError(text('webSearchFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
      },
    ).finally(() => {
      setSearchBusy('idle')
    })
  }

  /** 使用当前表单（或已保存）凭据与搜索配置执行一次测试搜索。 */
  const testSearch = (): void => {
    setSearchBusy('testing')
    setSearchError(undefined)
    setSearchNotice(undefined)
    void (async () => {
      try {
        const result = (await request('/api/magpie-search-test', 'POST', {
          baseUrl,
          ...(apiKey.trim() === '' ? {} : { apiKey }),
          searchMode,
          searchModel: searchModel.trim(),
        }, { account: owner, signal: writes.signal })) as { count: number; hasContent?: boolean }
        setSearchNotice(
          result.count === 0 && result.hasContent === true
            ? text('webSearchTestOkContent')
            : text('webSearchTestOk', { count: result.count }),
        )
      } catch (cause: unknown) {
        setSearchError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setSearchBusy('idle')
      }
    })()
  }

  const save = async (): Promise<void> => {
    if (!loaded || !owner) return
    credentialEdits.current++
    poller.cancel()
    setBusy('saving')
    setError(undefined)
    setNotice(undefined)
    try {
      const saved = await saveFields({
        baseUrl,
        ...(apiKey.trim() === '' ? {} : { apiKey }),
      })
      if (!active.current) return
      setBaseUrl(saved.baseUrl)
      setSavedUrl(saved.baseUrl)
      setHasApiKey(saved.hasApiKey)
      setHasWebKey(saved.hasWebKey)
      if (owner !== account.current) {
        setWebKey('')
        setWebKeyStatus('idle')
        setWebKeyError(undefined)
      }
      setSearchActive(saved.searchActive === true)
      setSearchRegistered(saved.searchRegistered === true)
      setSearchSwitchable(saved.searchSwitchable === true)
      setActiveSearchProvider(saved.activeSearchProvider)
      syncMcpState(saved)
      syncSkillsState(saved)
      setSkillsResult(undefined)
      setSkillsError(undefined)
      setSkillsAutoError(undefined)
      setSkillsDirError(undefined)
      // Never keep typed secrets in component state after they are stored.
      setApiKey('')
      // The connection save never resubmits an allowlist from the old form.
      setEnabled(saved.enabledModels)
      // A save can move the origin, the key, or the visible set: re-read the
      // rows so the list matches the picker the save just pushed out.
      setModels([])
      setNotice(text('connectionSaved'))
      await poller.reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('idle')
    }
  }

  const testConnection = async (): Promise<void> => {
    setBusy('testing')
    setError(undefined)
    setNotice(undefined)
    try {
      const result = (await request('/api/magpie-test', 'POST', { baseUrl, ...(apiKey.trim() === '' ? {} : { apiKey }) }, { account: owner, signal: writes.signal })) as { count: number }
      setNotice(text('testOk', { count: result.count }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('idle')
    }
  }

  if (!loaded) return (
    <section style={css.section}>
      {reconnected ? <p role="status" style={css.hint}>{text('reconnected')}</p> : null}
      {error === undefined ? <p role="status">{text('loadingSettings')}</p> : (
        <div style={css.card}>
          <p role="alert" style={css.error}>{error}</p>
          <Button variant="outline" onClick={() => { setError(undefined); setAttempt(n => n + 1) }}>{text('retryLoad')}</Button>
        </div>
      )}
    </section>
  )

  const working = busy !== 'idle'
  const incomplete = baseUrl.trim() === '' || (!hasApiKey && apiKey.trim() === '')
  const searchWorking = searchBusy !== 'idle'
  const searchNeedsModel = searchMode === 'model' && searchModel.trim() === ''
  const searchReadyToEnable = hasApiKey && baseUrl.trim() !== '' && !searchNeedsModel
  const knownSearchModel = searchModel !== '' && models.some((row) => row.id === searchModel)
  const showCustomModelInput = searchCustomModel || (searchModel !== '' && !knownSearchModel)
  const modelSelectValue = showCustomModelInput ? CUSTOM_SEARCH_MODEL : searchModel
  const searchToggleHint = !searchRegistered
    ? text('webSearchUnavailable')
    : !searchSwitchable
      ? text('webSearchManualSwitchHint')
      : searchActive
        ? text('webSearchActiveHint')
        : !hasApiKey || baseUrl.trim() === ''
          ? text('webSearchNeedsCredentials')
          : searchNeedsModel
            ? text('webSearchNeedsModel')
            : activeSearchProvider !== undefined
              ? text('webSearchOtherProviderHint', { provider: activeSearchProvider })
              : text('webSearchInactiveHint')

  /**
   * 标题右侧的一句话状态：收缩时也能看出该区块是否已经生效。首次读取完成前
   * 不显示，否则初始的 `false` 会先闪一下「不可用」。
   */
  const searchStatus: { text: string; on?: boolean } | undefined = !loaded
    ? undefined
    : !searchRegistered
      ? { text: text('statusUnavailable') }
      : searchActive
        ? { text: text('statusOn'), on: true }
        : { text: text('statusOff') }
  /** 界面增强的主体是输入框路由图标；Web Key 未保存时整块不可用。 */
  const enhancementsStatus: { text: string; on?: boolean } | undefined = !loaded
    ? undefined
    : !hasWebKey
      ? { text: text('statusUnset') }
      : showComposerIcon
        ? { text: text('statusOn'), on: true }
        : { text: text('statusOff') }

  /** MCP 卡片的连接目标是否就绪（地址+Key 都在）——决定能否勾选启用。 */
  const mcpReadyToEnable = hasApiKey && baseUrl.trim() !== ''
  /** 技能同步只用已保存的网关地址与 Key；表单里尚未保存的输入不算。 */
  const skillsReady = hasApiKey && baseUrl.trim() !== ''
  /** MCP 工具集的连接状态文案（更细，显示在卡片正文）。 */
  const mcpConnectionLine = (): string => {
    if (!mcpRegistered) return text('mcpHintDisabled')
    switch (mcpStatus?.state) {
      case 'connected':
        // `passthrough` means a local Magpie answered with its own find_tools /
        // call_tool pair, so on-demand is Magpie's doing, not ours.
        if (mcpMode === 'on-demand') return text('mcpModeOnDemand', { hub: mcpHubToolCount ?? 0 })
        if (mcpMode === 'passthrough') return text('mcpModePassthrough')
        return text('mcpModeDirect', { count: mcpRegisteredCount ?? mcpStatus.toolCount ?? 0 })
      case 'connecting':
        return text('mcpStatusConnecting')
      case 'reconnecting':
        return text('mcpStatusReconnecting')
      case 'failed':
        return mcpStatus.lastError !== undefined
          ? text('mcpStatusFailed', { message: mcpStatus.lastError })
          : text('mcpStatusFailedNoMessage')
      case 'disabled':
        return text('mcpStatusDisabled')
      default:
        return text('mcpStatusUnknown')
    }
  }
  /** MCP 标题右侧的一句话状态。 */
  const mcpCardStatus: { text: string; on?: boolean } | undefined = !loaded
    ? undefined
    : !mcpAvailable
      ? { text: text('statusUnavailable') }
      : !mcpEnabled
        ? { text: text('statusOff') }
        : !mcpRegistered
          ? { text: text('statusUnset') }
          : mcpStatus?.state === 'connected'
            ? { text: text('statusOn'), on: true }
            : mcpStatus?.state === 'failed'
              ? { text: text('statusUnavailable') }
              : { text: text('statusOn'), on: true }
  /** 技能同步卡片标题右侧：自动检查开启时提示会在启动时检查。 */
  const skillsCardStatus: { text: string; on?: boolean } | undefined = !loaded
    ? undefined
    : skillsAutoCheck
      ? { text: text('skillsStatusAuto'), on: true }
      : { text: text('skillsStatusManual') }
  const keptModified = skillsResult === undefined ? [] : keptNames(skillsResult, 'modified')
  const keptRemovedModified = skillsResult === undefined ? [] : keptNames(skillsResult, 'removed-modified')
  const keptYours = skillsResult === undefined ? [] : keptNames(skillsResult, 'yours')
  const keptOtherSource = skillsResult === undefined ? [] : keptNames(skillsResult, 'other-source')
  const keptLink = skillsResult === undefined ? [] : keptNames(skillsResult, 'link')

  return (
    <section style={css.section}>
      <header style={css.header}>
        <div style={css.brand}>
          <div style={css.heading}>
            <h2 style={css.title}>{text('title')}</h2>
            <span style={css.version}>v{PLUGIN_VERSION}</span>
          </div>
          <p style={css.intro}>{text('intro')}</p>
        </div>
        <div style={css.actions}>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={text('github')}
            title={text('github')}
            style={css.iconLink}
          >
            <svg width={18} height={18} viewBox="0 0 16 16" fill="currentColor" focusable="false" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
          </a>
        </div>
      </header>

      {reconnected ? <p role="status" style={css.hint}>{text('reconnected')}</p> : null}
      <div style={css.card}>
        <h3 style={css.cardTitle}>{text('connection')}</h3>
        <p style={css.hint}>{text('requiredNote')}</p>
        <div style={css.field}>
          <span style={css.label}>{text('baseUrl')}</span>
          <Input value={baseUrl} placeholder={text('baseUrlPlaceholder')} disabled={working} onChange={(event: { currentTarget: { value: string } }) => { credentialEdits.current++; setNotice(undefined); setBaseUrl(event.currentTarget.value) }} />
        </div>
        <div style={css.field}>
          <span style={css.label}>{text('apiKey')}</span>
          <Input type="password" value={apiKey} placeholder={text(hasApiKey ? 'apiKeySavedPlaceholder' : 'apiKeyPlaceholder')} disabled={working} onChange={(event: { currentTarget: { value: string } }) => { credentialEdits.current++; setNotice(undefined); setApiKey(event.currentTarget.value) }} />
        </div>
        <div style={css.row}>
          <Button variant="primary" disabled={!loaded || working || incomplete || skillsBusy || webKeyStatus === 'saving'} onClick={() => void save()}>
            {busy === 'saving' ? text('saving') : text('save')}
          </Button>
          <Button variant="outline" disabled={working || incomplete} onClick={() => void testConnection()}>
            {busy === 'testing' ? text('testing') : text('test')}
          </Button>
        </div>
        {error === undefined ? null : (
          <p role="alert" style={css.error}>
            {error}
          </p>
        )}
        {notice === undefined ? null : <p style={css.ok}>{notice}</p>}
        {loaded && incomplete ? <p style={css.hint}>{text('notConfigured')}</p> : null}
      </div>

      <CollapsibleCard
        title={text('enhancements')}
        status={enhancementsStatus?.text}
        statusOn={enhancementsStatus?.on}
        open={enhancementsOpen}
        onToggle={() => setEnhancementsOpen((open) => !open)}
      >
        <div style={css.field}>
          <span style={css.label}>{text('webKey')}</span>
          <Input type="password" value={webKey} placeholder={text(hasWebKey ? 'webKeySavedPlaceholder' : 'webKeyPlaceholder')} disabled={working || webKeyStatus === 'saving'} onChange={(event: { currentTarget: { value: string } }) => setWebKey(event.currentTarget.value)} />
          <p style={css.hint}>{text('webKeyHint')}</p>
        </div>
        <label style={css.switchRow}>
          <input
            type="checkbox"
            style={css.switchBox}
            checked={showComposerIcon}
            disabled={iconStatus === 'saving' || !hasWebKey}
            onChange={(event: { currentTarget: { checked: boolean } }) => applyShowComposerIcon(event.currentTarget.checked)}
          />
          <span style={css.switchText}>
            <span style={css.switchLabel}>{text('composerIcon')}</span>
            <span style={css.switchHint}>{hasWebKey ? text('composerIconHint') : text('composerIconNeedsWebKey')}</span>
          </span>
        </label>
        <div style={css.row}>
          <Button variant="outline" disabled={!loaded || working || webKeyStatus === 'saving' || webKey.trim() === ''} onClick={() => applyWebKey()}>
            {webKeyStatus === 'saving' ? text('saving') : text('save')}
          </Button>
          {webKeyStatus === 'saved' ? <span style={css.ok}>{text('webKeySaved')}</span> : null}
        </div>
        {iconStatus === 'saved' ? <p style={css.ok}>{text('composerIconSaved')}</p> : null}
        {webKeyError === undefined ? null : (
          <p role="alert" style={css.error}>
            {text('composerIconFailed', { message: webKeyError })}
          </p>
        )}
        {iconError === undefined ? null : (
          <p role="alert" style={css.error}>
            {text('composerIconFailed', { message: iconError })}
          </p>
        )}
      </CollapsibleCard>
      <CollapsibleCard
        title={text('webSearch')}
        status={searchStatus?.text}
        statusOn={searchStatus?.on}
        open={searchOpen}
        onToggle={() => setSearchOpen((open) => !open)}
      >
        <p style={css.hint}>{text('webSearchIntro')}</p>
        <label style={css.switchRow}>
          <input
            type="checkbox"
            style={css.switchBox}
            checked={searchActive}
            disabled={!loaded || working || searchWorking || !searchRegistered || !searchSwitchable || (!searchActive && !searchReadyToEnable)}
            onChange={(event: { currentTarget: { checked: boolean } }) => toggleSearchActive(event.currentTarget.checked)}
          />
          <span style={css.switchText}>
            <span style={css.switchLabel}>{text('webSearchToggle')}</span>
            <span style={css.switchHint}>{searchToggleHint}</span>
          </span>
        </label>
        <div style={css.field}>
          <span style={css.label}>{text('webSearchMode')}</span>
          <select
            style={css.select}
            value={searchMode}
            disabled={!loaded || working || searchWorking}
            onChange={(event: { currentTarget: { value: string } }) => {
              searchDirty.current = true
              setSearchError(undefined)
              setSearchNotice(undefined)
              setSearchMode(event.currentTarget.value === 'model' ? 'model' : 'mcp')
            }}
          >
            <option value="mcp">{text('webSearchModeMcp')}</option>
            <option value="model">{text('webSearchModeModel')}</option>
          </select>
          <p style={css.hint}>
            {searchMode === 'mcp'
              ? text('webSearchModeMcpHint')
              : text('webSearchModeModelHint', { baseUrl: baseUrl.trim().replace(/\/+$/, '') || 'http://127.0.0.1:3425/v1' })}
          </p>
        </div>
        {searchMode === 'model' ? (
          <div style={css.field}>
            <span style={css.label}>{text('webSearchModel')}</span>
            <select
              style={css.select}
              value={modelSelectValue}
              disabled={!loaded || working || searchWorking}
              onChange={(event: { currentTarget: { value: string } }) => {
                const picked = event.currentTarget.value
                searchDirty.current = true
                setSearchError(undefined)
                setSearchNotice(undefined)
                if (picked === CUSTOM_SEARCH_MODEL) {
                  setSearchCustomModel(true)
                  return
                }
                setSearchCustomModel(false)
                setSearchModel(picked)
              }}
            >
              <option value="">{text('webSearchModelPlaceholder')}</option>
              {models.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.displayName}
                </option>
              ))}
              <option value={CUSTOM_SEARCH_MODEL}>{text('webSearchModelCustomOption')}</option>
            </select>
            {showCustomModelInput ? (
              <Input
                value={searchModel}
                placeholder={text('webSearchModelCustomPlaceholder')}
                disabled={!loaded || working || searchWorking}
                onChange={(event: { currentTarget: { value: string } }) => {
                  searchDirty.current = true
                  setSearchError(undefined)
                  setSearchNotice(undefined)
                  setSearchModel(event.currentTarget.value)
                }}
              />
            ) : null}
          </div>
        ) : null}
        <div style={css.row}>
          <Button
            variant="outline"
            disabled={!loaded || working || searchWorking || searchNeedsModel}
            onClick={() => commitSearchSettings()}
          >
            {searchBusy === 'saving' ? text('saving') : text('webSearchSave')}
          </Button>
          <Button
            variant="outline"
            disabled={!loaded || working || searchWorking || incomplete || searchNeedsModel}
            onClick={() => testSearch()}
          >
            {searchBusy === 'testing' ? text('webSearchTesting') : text('webSearchTest')}
          </Button>
        </div>
        {searchError === undefined ? null : (
          <p role="alert" style={css.error}>
            {searchError}
          </p>
        )}
        {searchNotice === undefined ? null : <p style={css.ok}>{searchNotice}</p>}
      </CollapsibleCard>
      <CollapsibleCard
        title={text('mcp')}
        status={mcpCardStatus?.text}
        statusOn={mcpCardStatus?.on}
        open={mcpOpen}
        onToggle={() => setMcpOpen((open) => !open)}
      >
        <p style={css.hint}>{text('mcpIntro')}</p>
        <label style={css.switchRow}>
          <input
            type="checkbox"
            style={css.switchBox}
            checked={mcpEnabled}
            disabled={!loaded || mcpBusy || !mcpAvailable || (!mcpEnabled && !mcpReadyToEnable)}
            onChange={(event: { currentTarget: { checked: boolean } }) => toggleMcpEnabled(event.currentTarget.checked)}
          />
          <span style={css.switchText}>
            <span style={css.switchLabel}>{text('mcpToggle')}</span>
            <span style={css.switchHint}>
              {!mcpAvailable
                ? text('mcpUnavailable')
                : !mcpEnabled && !mcpReadyToEnable
                  ? text('mcpNeedsCredentials')
                  : mcpConnectionLine()}
            </span>
          </span>
        </label>
        {mcpEnabled ? (
          <label style={css.switchRow}>
            <input
              type="checkbox"
              style={css.switchBox}
              checked={mcpHideGetSkill}
              disabled={!loaded || mcpSavingHide || !mcpAvailable}
              onChange={(event: { currentTarget: { checked: boolean } }) => toggleMcpHideGetSkill(event.currentTarget.checked)}
            />
            <span style={css.switchText}>
              <span style={css.switchLabel}>{text('mcpHideGetSkill')}</span>
              <span style={css.switchHint}>{text('mcpHideGetSkillHint')}</span>
            </span>
          </label>
        ) : null}
        {mcpEnabled && mcpServerError !== undefined ? (
          <p role="alert" style={css.error}>
            {text('mcpStatusFailed', { message: mcpServerError })}
          </p>
        ) : null}
        <div style={css.row}>
          <Button
            variant="outline"
            disabled={!loaded || mcpTestBusy || mcpBusy || incomplete}
            onClick={() => testMcp()}
          >
            {mcpTestBusy ? text('mcpTesting') : text('mcpTest')}
          </Button>
          {mcpTestResult?.ok === true ? (
            <span style={css.ok}>
              {mcpTestResult.hubOff === true
                ? text('mcpTestHubOff')
                : text('mcpTestOk', { count: mcpTestResult.toolCount })}
            </span>
          ) : null}
        </div>
        {mcpTestResult?.ok === true && mcpTestResult.hubOff !== true && mcpTestResult.toolNames.length > 0 ? (
          <p style={css.hint}>{text('mcpTestTools', { names: mcpTestResult.toolNames.slice(0, 8).join(', ') })}</p>
        ) : null}
        {mcpTestResult?.ok === false ? (
          <p role="alert" style={css.error}>
            {text('mcpTestFailed', { message: mcpTestResult.error })}
          </p>
        ) : null}
        {mcpError === undefined ? null : (
          <p role="alert" style={css.error}>
            {mcpError}
          </p>
        )}
        {mcpNotice === undefined ? null : <p style={css.ok}>{mcpNotice}</p>}
      </CollapsibleCard>

      <CollapsibleCard
        title={text('skills')}
        status={skillsCardStatus?.text}
        statusOn={skillsCardStatus?.on}
        open={skillsOpen}
        onToggle={() => setSkillsOpen((open) => !open)}
      >
        <p style={css.hint}>{text('skillsIntro')}</p>
        <div style={css.field}>
          <span style={css.label}>{text('skillsDirMode')}</span>
          <select
            style={css.select}
            value={skillsDirMode}
            disabled={!loaded || working || skillsBusy || skillsSavingDir || skillsDirSource === 'env'}
            onChange={(event: { currentTarget: { value: string } }) =>
              changeSkillsDirMode(event.currentTarget.value === 'agents' ? 'agents' : 'dsh')
            }
          >
            <option value="dsh">{text('skillsDirModeDsh')}</option>
            <option value="agents">{text('skillsDirModeAgents')}</option>
          </select>
          <p style={css.hint}>
            {skillsDirSource === 'env'
              ? text('skillsDirEnvOverride')
              : skillsDirMode === 'agents'
                ? text('skillsDirModeAgentsHint')
                : text('skillsDirModeDshHint')}
          </p>
          {skillsDirError === undefined ? null : (
            <p role="alert" style={css.error}>
              {skillsDirError}
            </p>
          )}
        </div>
        {skillsDirs.length > 0 ? <p style={css.hint}>{text('skillsTargetDirs', { dirs: skillsDirs.join(', ') })}</p> : null}
        <div style={css.row}>
          <Button
            variant="outline"
            disabled={!loaded || working || skillsBusy || skillsSavingDir || !skillsReady}
            onClick={() => syncSkillsNow()}
          >
            {skillsBusy ? text('skillsSyncing') : text('skillsSyncNow')}
          </Button>
        </div>
        <label style={css.switchRow}>
          <input
            type="checkbox"
            style={css.switchBox}
            checked={skillsAutoCheck}
            disabled={!loaded || skillsSavingAuto || !skillsReady}
            onChange={(event: { currentTarget: { checked: boolean } }) => toggleSkillsAutoCheck(event.currentTarget.checked)}
          />
          <span style={css.switchText}>
            <span style={css.switchLabel}>{text('skillsAutoCheck')}</span>
            <span style={css.switchHint}>
              {skillsReady ? text('skillsAutoCheckHint') : text('skillsNeedsCredentials')}
            </span>
          </span>
        </label>
        {skillsError === undefined ? null : (
          <p role="alert" style={css.error}>
            {text('skillsFailed', { message: skillsError })}
          </p>
        )}
        {skillsAutoError === undefined ? null : (
          <p role="alert" style={css.error}>
            {skillsAutoError}
          </p>
        )}
        {skillsResult === undefined ? null : (
          <>
            <p style={css.ok}>
              {text('skillsSummary', {
                pulled: skillsResult.pulled.length,
                removed: skillsResult.removed.length,
                kept: skillsResult.kept.length,
                total: skillsResult.total,
              })}
            </p>
            {skillsResult.tooBig.length > 0 ? (
              <p style={css.hint}>{text('skillsTooBig', { names: skillsResult.tooBig.join(', ') })}</p>
            ) : null}
            {keptModified.length > 0 ? (
              <p style={css.hint}>{text('skillsKeptModified', { names: keptModified.join(', ') })}</p>
            ) : null}
            {keptRemovedModified.length > 0 ? (
              <p style={css.hint}>{text('skillsKeptRemovedModified', { names: keptRemovedModified.join(', ') })}</p>
            ) : null}
            {keptYours.length > 0 ? (
              <p style={css.hint}>{text('skillsKeptYours', { names: keptYours.join(', ') })}</p>
            ) : null}
            {keptOtherSource.length > 0 ? (
              <p style={css.hint}>{text('skillsKeptOtherSource', { names: keptOtherSource.join(', ') })}</p>
            ) : null}
            {keptLink.length > 0 ? (
              <p style={css.hint}>{text('skillsKeptLink', { names: keptLink.join(', ') })}</p>
            ) : null}
          </>
        )}
      </CollapsibleCard>

      {unsaved ? <p role="status" style={css.hint}>{text('saveBeforeModels')}</p> : null}
      {refreshState === 'pending' ? <p role="status" style={css.hint}>{text('modelsPending')}</p> : null}
      {refreshState === 'failed' ? (
        <div style={css.row}>
          <p role="alert" style={css.error}>{text('modelsUnavailable')}</p>
          <Button variant="outline" disabled={working || unsaved} onClick={() => void poller.reload()}>{text('retryModels')}</Button>
        </div>
      ) : null}
      <ModelListEditor
        key={edit}
        models={models}
        enabled={enabled}
        onFetch={fetchCandidates}
        onEnabledChange={applyEnabled}
        disabled={!loaded || working || unsaved}
        fetchable={!incomplete}
        status={modelsStatus}
        failure={modelsError}
      />

    </section>
  )
}

export { NS }
