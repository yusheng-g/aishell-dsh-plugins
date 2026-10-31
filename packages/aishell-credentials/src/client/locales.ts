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
  'mode.unavailable.hint': '无法读取权限模式；切换按钮暂不可用',
  'mode.switchToReadonly': '切换为只读模式',
  'mode.switchToReadwrite': '切换为读写模式',

  // Credential form — hint and field copy shared by both entry paths.
  'section.credentials.hint.prefix': '需要进行华为云 IAM 认证，建议从',
  'section.credentials.hint.link': 'API Explorer',
  'section.credentials.hint.suffix': '获取临时凭据，避免使用永久凭据。',
  'section.credentials.saving': '保存中…',

  // Credential form — shown when a tool call asks for credentials and none
  // are stored, and when a chip opens it directly (the form is the only
  // credential surface). Same fields either way; only the title differs,
  // because the context does (a tool call is blocked on one, not the other).
  'form.title.manual': '配置华为云凭据',
  'form.prefilledFromEnv': '检测到环境变量，已填入表单',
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

  // Browser login — the optional second entry, shown only when this machine
  // can receive the callback.
  'form.intro': '需要进行华为云 IAM 认证',
  // Shown for the moment before the reachability probe answers. Short, because
  // on a deployment that supports browser login it is barely visible.
  'form.checking': '正在检查登录方式…',
  'form.browser.action': '浏览器登录',
  'form.browser.aksk': '我有AK/SK',
  // The exit from the card itself. Named for what it does to the *agent* —
  // the card is a takeover, so declining it is the only way to get the
  // composer back, and the model needs to know the person said no.
  'form.browser.decline': '暂不认证',
  // The waiting panel. `{seconds}` and `{minutes}` are filled by the form;
  // the countdown is shown in whichever unit reads better at that moment.
  'form.browser.waiting': '正在等待浏览器完成登录…',
  'form.browser.countdown': '剩余 {time}',
  'form.browser.reopen': '重新打开',
  'form.back': '返回',
  'form.browser.blocked': '浏览器拦截了新标签页，请允许弹出窗口后重试。',
  'form.browser.failed': '浏览器登录未完成：',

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
  'mode.unavailable.hint': 'Could not read the permission mode; the toggle is unavailable',
  'mode.switchToReadonly': 'Switch to read-only mode',
  'mode.switchToReadwrite': 'Switch to read-write mode',

  // Credential form — hint and field copy shared by both entry paths.
  'section.credentials.hint.prefix': 'Authenticate against Huawei Cloud IAM. Obtain temporary credentials from',
  'section.credentials.hint.link': 'API Explorer',
  'section.credentials.hint.suffix': 'and avoid permanent ones.',
  'section.credentials.saving': 'Saving…',

  // Credential form — see the Chinese dictionary.
  'form.title.manual': 'Configure Huawei Cloud credentials',
  'form.prefilledFromEnv': 'Detected environment variables — filled in from them',
  'form.submit': 'Submit',
  'form.dismiss': 'Cancel',
  'form.failed': 'Could not save credentials',
  'form.clear': 'Clear',
  'form.clearing': 'Clearing…',
  'form.clear.failed': 'Could not clear credentials',
  'error.unreachable': 'Could not reach the host credential service: ',

  // Browser login — see the Chinese dictionary.
  'form.intro': 'Huawei Cloud IAM authentication is required',
  'form.checking': 'Checking sign-in options…',
  'form.browser.action': 'Sign in with a browser',
  'form.browser.aksk': 'I have one',
  'form.browser.decline': 'Not now',
  'form.browser.waiting': 'Waiting for the browser sign-in to finish…',
  'form.browser.countdown': '{time} left',
  'form.browser.reopen': 'Reopen',
  'form.back': 'Back',
  'form.browser.blocked': 'The browser blocked the new tab. Allow pop-ups for this page, then try again.',
  'form.browser.failed': 'The browser sign-in did not complete: ',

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
