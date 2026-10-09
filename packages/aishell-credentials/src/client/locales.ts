/**
 * aishell credentials locale dictionaries.
 *
 * @module @huaweidevtools/aishell-dsh-client-credentials/client/locales
 */

/** Dictionary namespace owned by this plugin. */
export const NS = 'aishell' as const

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  // Composer chip.
  'account.unconfigured': '未配置华为云 IAM 凭据',
  'mode.readonly': '只读',
  'mode.readwrite': '读写',
  'mode.unavailable': '权限模式不可用',
  'mode.readonly.hint': '当前：只读 — 只允许查询云资源，点击切换为读写',
  'mode.readwrite.hint': '当前：读写 — 允许变更云资源，点击切换为只读',
  'mode.unavailable.hint': '无法从 MCP 服务器读取权限模式；切换按钮暂不可用',
  'mode.switchToReadonly': '切换为只读模式',
  'mode.switchToReadwrite': '切换为读写模式',

  // Settings section — headings and prose.
  'section.settings.summary': '华为云 AI Shell 设置。',
  'section.credentials.title': '凭据',
  'section.credentials.hint.prefix': '需要进行华为云 IAM 认证，建议从',
  'section.credentials.hint.link': 'API Explorer',
  'section.credentials.hint.suffix': '获取临时凭据，避免使用永久凭据。',
  'section.credentials.saved': '校验通过，已存入 keyring。',
  'section.credentials.save': '保存',
  'section.credentials.saving': '保存中…',
  'section.credentials.clear': '清除',

  // Credential form — shown when the MCP server asks for credentials and none
  // are stored. Same fields and same guidance as the settings section; only the
  // title differs, because the context does (a tool call is blocked on this).
  'form.title': '需要华为云凭据',
  'form.submit': '提交',
  'form.dismiss': '取消',
  'form.failed': '保存凭据失败',

  // Field labels: the credential terms stay in English (AK/SK/Token are the
  // vocabulary users see in the Huawei Cloud console); only the parenthetical
  // qualifiers are localized.
  'section.field.accessKey': 'Access Key',
  'section.field.accessKey.placeholder': '华为云 Access Key',
  'section.field.accessKey.hint':
    'Access Key 与 Secret Key 须同时填写，只填其一时不会保存。',
  'section.field.secretKey': 'Secret Key',
  'section.field.secretKey.placeholder': '华为云 Secret Key',
  'section.field.secretKey.hint': '与 Access Key 配对使用，不在任何界面回显。',
  'section.field.token': 'Security Token（可选）',
  'section.field.token.placeholder': '华为云 Security Token',
  'section.field.token.hint': '仅临时凭据需要填写。',
} as const

/** English dictionary. */
export const en = {
  // Composer chip.
  'account.unconfigured': 'No Huawei Cloud IAM credentials',
  'mode.readonly': 'Read-only',
  'mode.readwrite': 'Read-write',
  'mode.unavailable': 'Mode unavailable',
  'mode.readonly.hint': 'Read-only — cloud queries only. Click for read-write',
  'mode.readwrite.hint': 'Read-write — cloud changes allowed. Click for read-only',
  'mode.unavailable.hint': 'Could not read the permission mode from the MCP server; the toggle is unavailable',
  'mode.switchToReadonly': 'Switch to read-only mode',
  'mode.switchToReadwrite': 'Switch to read-write mode',

  // Settings section — headings and prose.
  'section.settings.summary': 'Huawei Cloud AI Shell settings.',
  'section.credentials.title': 'Credentials',
  'section.credentials.hint.prefix': 'Authenticate against Huawei Cloud IAM. Obtain temporary credentials from',
  'section.credentials.hint.link': 'API Explorer',
  'section.credentials.hint.suffix': 'and avoid permanent ones.',
  'section.credentials.saved': 'Verified and saved to keyring.',
  'section.credentials.save': 'Save',
  'section.credentials.saving': 'Saving…',
  'section.credentials.clear': 'Clear',

  // Credential form — see the Chinese dictionary.
  'form.title': 'Huawei Cloud credentials required',
  'form.submit': 'Submit',
  'form.dismiss': 'Cancel',
  'form.failed': 'Could not save credentials',

  // Field labels.
  'section.field.accessKey': 'Access Key',
  'section.field.accessKey.placeholder': 'Huawei Access Key',
  'section.field.accessKey.hint':
    'Access Key and Secret Key are stored as a pair; one without the other is not saved.',
  'section.field.secretKey': 'Secret Key',
  'section.field.secretKey.placeholder': 'Huawei Secret Key',
  'section.field.secretKey.hint': 'Used together with the Access Key; never displayed again.',
  'section.field.token': 'Security Token (optional)',
  'section.field.token.placeholder': 'Huawei Security Token',
  'section.field.token.hint': 'Required only for temporary credentials.',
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
