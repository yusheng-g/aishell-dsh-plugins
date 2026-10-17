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
  'account.unconfigured': '未配置凭据',
  'mode.readonly': '只读',
  'mode.readwrite': '读写',
  'mode.unavailable': '权限模式不可用',
  'mode.readonly.hint': '当前：只读 — 只允许查询云资源，点击切换为读写',
  'mode.readwrite.hint': '当前：读写 — 允许变更云资源，点击切换为只读',
  'mode.unavailable.hint': '无法从 MCP 服务器读取权限模式；切换按钮暂不可用',
  'mode.switchToReadonly': '切换为只读模式',
  'mode.switchToReadwrite': '切换为读写模式',

  // Credential form — hint and field copy shared by both entry paths.
  'section.credentials.hint.prefix': '需要进行华为云 IAM 认证，建议从',
  'section.credentials.hint.link': 'API Explorer',
  'section.credentials.hint.suffix': '获取临时凭据，避免使用永久凭据。',
  'section.credentials.saving': '保存中…',

  // Credential form — shown when the MCP server asks for credentials and none
  // are stored, and when a chip opens it directly (the form is the only
  // credential surface). Same fields either way; only the title differs,
  // because the context does (a tool call is blocked on one, not the other).
  'form.title': '需要华为云凭据',
  'form.title.manual': '配置华为云凭据',
  'form.submit': '提交',
  'form.dismiss': '取消',
  'form.failed': '保存凭据失败',
  // Clear button + its failure copy — the button only shows when credentials
  // exist, so the strings never render in an empty state.
  'form.clear': '清除',
  'form.clearing': '清除中…',
  'form.clear.failed': '清除凭据失败',
  // Transport failures surfaced by the save/clear routes. Displayed verbatim
  // in the form's error row, so they are user copy like everything else here.
  'error.unreachable': '无法连接宿主凭据服务：',
  'error.clear.serverFailed': '本机凭据已清除，但服务端凭据未清除（HTTP {status}）',
  'error.clear.serverUnreachable': '本机凭据已清除，但无法连接 MCP 服务器清除服务端凭据：',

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
  'account.unconfigured': 'No credentials',
  'mode.readonly': 'Read-only',
  'mode.readwrite': 'Read-write',
  'mode.unavailable': 'Mode unavailable',
  'mode.readonly.hint': 'Read-only — cloud queries only. Click for read-write',
  'mode.readwrite.hint': 'Read-write — cloud changes allowed. Click for read-only',
  'mode.unavailable.hint': 'Could not read the permission mode from the MCP server; the toggle is unavailable',
  'mode.switchToReadonly': 'Switch to read-only mode',
  'mode.switchToReadwrite': 'Switch to read-write mode',

  // Credential form — hint and field copy shared by both entry paths.
  'section.credentials.hint.prefix': 'Authenticate against Huawei Cloud IAM. Obtain temporary credentials from',
  'section.credentials.hint.link': 'API Explorer',
  'section.credentials.hint.suffix': 'and avoid permanent ones.',
  'section.credentials.saving': 'Saving…',

  // Credential form — see the Chinese dictionary.
  'form.title': 'Huawei Cloud credentials required',
  'form.title.manual': 'Configure Huawei Cloud credentials',
  'form.submit': 'Submit',
  'form.dismiss': 'Cancel',
  'form.failed': 'Could not save credentials',
  'form.clear': 'Clear',
  'form.clearing': 'Clearing…',
  'form.clear.failed': 'Could not clear credentials',
  'error.unreachable': 'Could not reach the host credential service: ',
  'error.clear.serverFailed': 'Local credentials were cleared, but the server copy was not (HTTP {status})',
  'error.clear.serverUnreachable': 'Local credentials were cleared, but the MCP server could not be reached to clear the server copy: ',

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
