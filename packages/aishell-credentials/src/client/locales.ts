/**
 * aishell credentials locale dictionaries.
 *
 * @module @huaweicloud/aishell-dsh-client-credentials/client/locales
 */

/** Dictionary namespace owned by this plugin. */
export const NS = 'aishell' as const

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'account.unconfigured': '未配置华为云 IAM 凭据',
  'mode.readonly': '只读',
  'mode.readwrite': '读写',
  'mode.readonly.hint': '当前：只读 — 点击切换为读写',
  'mode.readwrite.hint': '当前：读写 — 点击切换为只读',
} as const

/** English dictionary. */
export const en = {
  'account.unconfigured': 'No Huawei Cloud IAM credentials',
  'mode.readonly': 'Read-only',
  'mode.readwrite': 'Read-write',
  'mode.readonly.hint': 'Read-only — click for read-write',
  'mode.readwrite.hint': 'Read-write — click for read-only',
} as const

/** All keys (derived from the zh dictionary, the source of truth). */
export type AishellLocaleKey = keyof typeof zh

// Merge the `aishell` namespace into the framework's LocaleNamespaceMap so
// PropsLocale<'aishell'> resolves to a typed `t` at compile time.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    aishell: AishellLocaleKey
  }
}
