/**
 * AI Shell skill-manager settings section.
 *
 * Renders the installable-skill catalog: a searchable list with an
 * installed-only filter, install/upgrade/remove actions per row, an
 * expandable preview of the published `SKILL.md` fetched on demand, and an
 * installed/total/installable count line. All actions go through callbacks
 * injected by the browser half's `apply()`; catalog command strings never
 * reach this component.
 */

import { useMemo, useState, type ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pulls the settings-surface SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AishellSkillDetail, AishellSkillSummary } from '../types.ts'

/** Install state returned by the install/remove actions. */
export interface AishellInstallState {
  readonly installed: boolean
  readonly upgradeable: boolean
}

/** Injected callbacks bound in apply() and spread as props by the renderer. */
export interface AishellSkillManagerInjected {
  /** List every catalog skill with its install state. */
  listSkills: () => Promise<readonly AishellSkillSummary[]>
  /** Fetch one skill's published `SKILL.md` and frontmatter. */
  skillDetail: (name: string) => Promise<AishellSkillDetail>
  /** Install one skill by name. */
  installSkill: (name: string) => Promise<AishellInstallState>
  /** Remove one skill by name. */
  removeSkill: (name: string) => Promise<AishellInstallState>
  /** Refresh the catalog from the network immediately. */
  refreshCatalog: () => Promise<{ count: number }>
}

/** Full component props: section owner share + inject face. */
export type AishellSkillManagerSectionProps =
  & PropsRuntime<'settings.section'>
  & Partial<AishellSkillManagerInjected>

/** One row's transient action state. */
interface RowState {
  readonly busy: boolean
  readonly error: string | undefined
}

/** Render the skill catalog management panel. */
export function AishellSkillManagerSection(props: AishellSkillManagerSectionProps): ReactNode {
  const { listSkills, skillDetail, installSkill, removeSkill, refreshCatalog } = props
  const [skills, setSkills] = useState<readonly AishellSkillSummary[] | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [installedOnly, setInstalledOnly] = useState(false)
  const [rowStates, setRowStates] = useState<Record<string, RowState>>({})
  const [expanded, setExpanded] = useState<Record<string, AishellSkillDetail | undefined>>({})

  const reload = async (): Promise<void> => {
    setLoading(true)
    setError(undefined)
    try {
      setSkills(await listSkills?.() ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  // Load once when the callbacks arrive.
  if (skills === undefined && !loading && listSkills !== undefined) {
    void reload()
  }

  const visible = useMemo(() => {
    const list = skills ?? []
    const needle = query.trim().toLowerCase()
    return list.filter(skill =>
      (!installedOnly || skill.installed)
      && (needle === '' || skill.name.includes(needle) || skill.description.toLowerCase().includes(needle)))
  }, [skills, query, installedOnly])

  const installedCount = useMemo(
    () => (skills ?? []).filter(skill => skill.installed).length, [skills])
  const totalCount = skills?.length ?? 0

  const setRow = (name: string, next: RowState): void => {
    setRowStates(previous => ({ ...previous, [name]: next }))
  }

  const afterAction = async (name: string, action: () => Promise<AishellInstallState>): Promise<void> => {
    setRow(name, { busy: true, error: undefined })
    setNotice(undefined)
    try {
      await action()
      await reload()
      setRow(name, { busy: false, error: undefined })
    } catch (err) {
      setRow(name, { busy: false, error: err instanceof Error ? err.message : String(err) })
    }
  }

  const onInstall = (name: string): void => {
    void afterAction(name, () => installSkill?.(name) ?? Promise.resolve({ installed: false, upgradeable: false }))
  }

  const onRemove = (name: string): void => {
    void afterAction(name, () => removeSkill?.(name) ?? Promise.resolve({ installed: false, upgradeable: false }))
  }

  const onRefresh = async (): Promise<void> => {
    setLoading(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const { count } = await refreshCatalog?.() ?? { count: 0 }
      setNotice(`Catalog refreshed (${count} skills).`)
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const onToggle = async (name: string): Promise<void> => {
    if (expanded[name] !== undefined) {
      setExpanded(previous => {
        const next = { ...previous }
        delete next[name]
        return next
      })
      return
    }
    setExpanded(previous => ({ ...previous, [name]: undefined }))
    try {
      const detail = await skillDetail?.(name)
      if (detail !== undefined) {
        setExpanded(previous => ({ ...previous, [name]: detail }))
      }
    } catch (err) {
      setExpanded(previous => {
        const next = { ...previous }
        delete next[name]
        return next
      })
      setRow(name, { busy: false, error: err instanceof Error ? err.message : String(err) })
    }
  }

  const inputStyle: React.CSSProperties = {
    boxSizing: 'border-box',
    width: '100%',
    height: 32,
    padding: '0 10px',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: 8,
    font: 'inherit',
    fontSize: 14,
    lineHeight: '22px',
    background: 'var(--dsw-alias-bg-layer-1)',
    color: 'var(--dsw-alias-label-primary)',
  }
  const primaryButtonStyle: React.CSSProperties = {
    background: 'var(--dsw-alias-button-primary-fill)',
    color: 'var(--dsw-alias-label-primary-foreground)',
    border: 'none',
    borderRadius: 8,
    padding: '4px 14px',
    fontSize: 13,
    cursor: 'pointer',
  }
  const secondaryButtonStyle: React.CSSProperties = {
    border: '0.5px solid var(--dsw-alias-border-l3)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    borderRadius: 8,
    padding: '4px 14px',
    fontSize: 13,
    cursor: 'pointer',
  }
  const chipStyle = (active: boolean): React.CSSProperties => ({
    fontSize: 11,
    lineHeight: '16px',
    padding: '1px 8px',
    borderRadius: 999,
    background: active ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-bg-layer-2)',
    color: active ? 'var(--dsw-alias-label-primary-foreground)' : 'var(--dsw-alias-label-tertiary)',
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 720, color: 'var(--dsw-alias-label-primary)' }}>
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 16, lineHeight: '24px', fontWeight: 500, color: 'var(--dsw-alias-label-primary)' }}>
          Skills
        </h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-tertiary)' }}>
          Installable Huawei Cloud skills from the AI Shell catalog. Installed skills are available to every session immediately.
        </p>
      </div>

      <div style={{ display: 'flex', gap: 8, borderTop: '0.5px solid var(--dsw-alias-border-l4)', paddingTop: 12 }}>
        <input
          value={query}
          onChange={e => setQuery(e.target.value)}
          style={inputStyle}
          placeholder="Search skills"
          autoComplete="off"
        />
        <button type="button" onClick={onRefresh} disabled={loading}
          style={{ ...secondaryButtonStyle, opacity: loading ? 0.5 : 1, cursor: loading ? 'default' : 'pointer' }}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none' }}>
          <input
            type="checkbox"
            checked={installedOnly}
            onChange={e => setInstalledOnly(e.target.checked)}
          />
          Installed only
        </label>
        <span style={{ flex: 1 }} />
        {skills !== undefined && (
          <span>
            {`Installed ${installedCount} / ${totalCount} · ${totalCount - installedCount} installable`}
          </span>
        )}
      </div>

      {error && <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' }}>{error}</p>}
      {notice && <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-success-primary)' }}>{notice}</p>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {visible.map(skill => {
          const row = rowStates[skill.name] ?? { busy: false, error: undefined }
          const detail = expanded[skill.name]
          return (
            <div key={skill.name} style={{
              border: '0.5px solid var(--dsw-alias-border-l4)',
              borderRadius: 8,
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 14, lineHeight: '20px', fontWeight: 500, wordBreak: 'break-all' }}>
                  {skill.name}
                </span>
                {skill.installed
                  ? <span style={chipStyle(!skill.upgradeable)}>{skill.upgradeable ? 'Upgradeable' : 'Installed'}</span>
                  : <span style={chipStyle(false)}>Not installed</span>}
                <span style={{ flex: 1 }} />
                {skill.installed && skill.upgradeable && (
                  <button type="button" onClick={() => onInstall(skill.name)} disabled={row.busy}
                    style={{ ...primaryButtonStyle, opacity: row.busy ? 0.5 : 1, cursor: row.busy ? 'default' : 'pointer' }}>
                    {row.busy ? 'Working…' : 'Upgrade'}
                  </button>
                )}
                {!skill.installed && (
                  <button type="button" onClick={() => onInstall(skill.name)} disabled={row.busy}
                    style={{ ...primaryButtonStyle, opacity: row.busy ? 0.5 : 1, cursor: row.busy ? 'default' : 'pointer' }}>
                    {row.busy ? 'Installing…' : 'Install'}
                  </button>
                )}
                {skill.installed && (
                  <button type="button" onClick={() => onRemove(skill.name)} disabled={row.busy}
                    style={{ ...secondaryButtonStyle, opacity: row.busy ? 0.5 : 1, cursor: row.busy ? 'default' : 'pointer' }}>
                    {row.busy ? 'Working…' : 'Remove'}
                  </button>
                )}
                <button type="button" onClick={() => void onToggle(skill.name)}
                  style={{ ...secondaryButtonStyle, padding: '4px 10px' }}>
                  {detail !== undefined ? '−' : '+'}
                </button>
              </div>
              <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' }}>
                {skill.description}
              </p>
              {row.error && (
                <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-state-warn-label)' }}>{row.error}</p>
              )}
              {detail !== undefined && (
                <pre style={{
                  margin: 0,
                  padding: 8,
                  maxHeight: 320,
                  overflow: 'auto',
                  fontSize: 12,
                  lineHeight: '18px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  background: 'var(--dsw-alias-bg-layer-2)',
                  borderRadius: 8,
                  color: 'var(--dsw-alias-label-secondary)',
                }}>
                  {detail.skillMd}
                </pre>
              )}
            </div>
          )
        })}
        {skills !== undefined && visible.length === 0 && (
          <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' }}>
            {installedOnly && query.trim() === ''
              ? 'No installed skills.'
              : 'No catalog skills match the current filter.'}
          </p>
        )}
        {skills === undefined && (
          <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' }}>
            Loading catalog…
          </p>
        )}
      </div>
    </div>
  )
}
