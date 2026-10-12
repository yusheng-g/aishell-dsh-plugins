/**
 * The aishell row's Edit-card extension: read-only credential line + the
 * live gateway model catalog.
 *
 * The Models page's own editor for an adapter family it does not know renders
 * the host's fallback hint ("other fields live in cordis.patch.yml") with a
 * disabled Apply — nothing to edit, because the aishell profile has no fields
 * the host editor knows how to write. What the user actually needs from this
 * card is the other direction: to READ the family's state. The credentials
 * are managed by `aishell-credentials` (Settings → AI Shell), so the card
 * shows their verified state, read-only; the model catalog comes from the
 * gateway through the Host half's `api/aishell/models` route and is likewise
 * read-only — the gateway owns it.
 *
 * @module @huaweidevtools/aishell-dsh-llm/client/ProviderCard
 */

import { useEffect, useState, type ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  InjectFace, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots'

/** The route body the Host half answers (see its ModelsRouteBody). */
interface ModelsRouteBody {
  readonly credentialsPresent: boolean
  readonly models: ReadonlyArray<{
    readonly id: string
    readonly inputModalities: readonly string[]
  }>
}

/**
 * Credential presence, read from the settings namespace `aishell-credentials`
 * owns. The card only needs the two non-secret fields; reading them through
 * configForms keeps this plugin free of a second data path to the Host.
 */
export interface CredentialSnapshot {
  readonly credentialsStored: boolean
  readonly accessKeyIdHint: string
}

/** Full component props: the seat's owner share + the inject face. */
export type AishellProviderCardProps =
  & PropsRuntime<'settings.models.provider-card'>
  & InjectFace<AishellProviderCardInjected>

/** Injected hooks bound in the client half's apply(). */
export interface AishellProviderCardInjected {
  hooks: {
    /** Credential presence from the aishell-client-credentials namespace. */
    credentials: SnapshotStore<CredentialSnapshot>
  }
}

/**
 * Render the aishell family's card extension.
 *
 * The parent renders this inside the host editor's card (below its fallback
 * hint), so the visual style follows the surrounding card rather than opening
 * a panel of its own: one status line and one catalog list, no buttons — the
 * host card's Cancel stays the only control, and managing credentials belongs
 * to the AI Shell settings section.
 */
export function AishellProviderCard(props: AishellProviderCardProps): ReactNode {
  const status = props.useCredentials(snapshot => snapshot)
  const [catalog, setCatalog] = useState<ModelsRouteBody | undefined>(undefined)
  const [catalogError, setCatalogError] = useState<string | undefined>(undefined)

  useEffect(() => {
    let cancelled = false
    fetch(MODELS_ROUTE)
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json() as Promise<ModelsRouteBody>
      })
      .then(body => { if (!cancelled) { setCatalog(body); setCatalogError(undefined) } })
      .catch(error => {
        if (!cancelled) setCatalogError(error instanceof Error ? error.message : String(error))
      })
    return () => { cancelled = true }
  }, [])

  const configured = status.credentialsStored
  const labelStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 12,
    lineHeight: '18px',
    fontWeight: 500,
    color: 'var(--dsw-alias-label-secondary)',
  }
  const valueStyle: React.CSSProperties = {
    fontSize: 12,
    lineHeight: '18px',
    color: configured
      ? 'var(--dsw-alias-label-primary)'
      : 'var(--dsw-alias-label-quaternary)',
  }
  const rowStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  }
  const sectionStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    borderTop: '0.5px solid var(--dsw-alias-border-l4)',
    marginTop: 12,
    paddingTop: 12,
  }
  const modelStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 13,
    lineHeight: '20px',
    color: 'var(--dsw-alias-label-primary)',
  }

  return (
    <div style={sectionStyle}>
      <div style={rowStyle}>
        <span style={labelStyle}>
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              flex: 'none',
              background: configured
                ? 'var(--dsw-alias-state-success-primary)'
                : 'var(--dsw-alias-label-quaternary)',
            }}
            aria-hidden="true"
          />
          凭据（由 AI Shell 插件管理，只读）
        </span>
        <span style={valueStyle}>
          {configured
            ? `已验证账号：${status.accessKeyIdHint || '已存储'}`
            : '未配置 — 在 设置 → AI Shell 中保存 AK/SK'}
        </span>
      </div>
      <div style={rowStyle}>
        <span style={labelStyle}>模型目录（来自 aishell 网关，只读）</span>
        {catalogError !== undefined
          ? <span style={valueStyle}>目录获取失败：{catalogError}</span>
          : catalog === undefined
            ? <span style={valueStyle}>获取中…</span>
            : catalog.models.length === 0
              ? (
                <span style={valueStyle}>
                  {catalog.credentialsPresent
                    ? '网关未返回任何模型'
                    : '需要凭据才能获取（先在上面配置 AK/SK）'}
                </span>
              )
              : (
                <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {catalog.models.map(model => (
                    <li key={model.id} style={modelStyle}>
                      <span aria-hidden="true">·</span>
                      <span>{model.id}</span>
                      {model.inputModalities.length > 0
                        ? (
                          <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-quaternary)' }}>
                            {model.inputModalities.join(' / ')} 输入
                          </span>
                        )
                        : null}
                    </li>
                  ))}
                </ul>
              )}
      </div>
    </div>
  )
}

/**
 * Host route, written document-relative like the credential routes the
 * sibling plugin uses: the served index carries `<base href="./">`, so the
 * request lands on the same origin that serves the page — which carries the
 * browser-session cookie the route's authentication fence requires.
 */
const MODELS_ROUTE = 'api/aishell/models'
