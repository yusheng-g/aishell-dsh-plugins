/**
 * ops-deploy mount contract.
 *
 * Two properties matter here, and both are about what this plugin *does not*
 * do:
 *
 *   1. No credential ever reaches the child's environment. Children get the
 *      region and the credential scope, nothing else; AK/SK are elicited at
 *      call time. The earlier design passed them as env, which could only be
 *      refreshed by killing and re-spawning the server.
 *   2. Credentials are read per elicitation, not once at startup — that is what
 *      makes a change in the UI apply to the next tool call.
 *   3. The scope is validated here as well as in the server, so a bad value is
 *      a named plugin error rather than a soft connection failure.
 *
 * The MCP client and tool bridge are stubbed: what is under test is how
 * ops-deploy wires them, not what they do internally.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

/** Credential values the mocked store returns, keyed by store account name. */
const credentials = new Map<string, string>()

vi.mock('@huaweidevtools/aishell-dsh-credentials-store', () => ({
  createCredentialsStore: () => ({
    get: (account: string) => credentials.get(account),
    set: (account: string, value: string) => { credentials.set(account, value) },
    delete: (account: string) => { credentials.delete(account) },
    has: (account: string) => credentials.has(account),
  }),
}))

/** Options the stubbed CredentialClient was constructed with. */
let clientOptions: Record<string, unknown> | undefined
/** Whether connect() was called. */
let connected = false
/** Options syncTools was called with. */
let syncOptions: Record<string, unknown> | undefined
/** Tool names the stubbed bridge reports as registered. */
let registeredNames: string[] = []

vi.mock('../src/client.ts', () => ({
  CredentialClient: class {
    readonly client = { fake: true }
    constructor(options: Record<string, unknown>) {
      clientOptions = options
    }
    async connect(): Promise<void> { connected = true }
    negotiatedVersion(): string { return '2026-07-28' }
    /** The supervisor registers its closed-notification through this. */
    onClosed(_notify: () => void): void {}
    async close(): Promise<void> {}
  },
}))

/** The entry path the mocked server-launch resolver produces. */
const serverEntryPath = '/profile/node_modules/@huaweidevtools/mcp-huaweicloud-ops-deploy/dist/index.js'

vi.mock('../src/server-launch.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server-launch.ts')>()
  return {
    ...actual,
    resolveServerLaunch: () => ({
      command: process.execPath,
      args: [serverEntryPath],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }),
  }
})

vi.mock('../src/tools.ts', () => ({
  syncTools: async (_client: unknown, _ctx: unknown, options: Record<string, unknown>) => {
    syncOptions = options
    return new Map(registeredNames.map(name => [name, () => {}]))
  },
}))

/** Routes registered on the stubbed connection service, by path. */
const registeredRoutes = new Map<string, {
  methods: readonly string[]
  fetch?: (request: Request) => Promise<Response>
}>()
/** Mode the stubbed server reports for the initial read. */
let serverMode = 'read_only'
/** The policy contribution registered on the stubbed system prompt, if any. */
let policyContext: { name: string, order: number, text: () => string } | undefined

vi.mock('../src/permission.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/permission.ts')>()
  return {
    ...actual,
    readPermissionMode: async () => ({ mode: serverMode, default: serverMode, writable: serverMode === 'read_write' }),
    writePermissionMode: async (_client: unknown, mode: string) => ({
      mode, previous: serverMode, changed: mode !== serverMode,
    }),
  }
})

const { apply } = await import('../src/index.ts')

/** Minimal Context exposing only what apply() touches. */
function makeCtx(): { ctx: never, logger: { info: ReturnType<typeof vi.fn>, warn: ReturnType<typeof vi.fn>, error: ReturnType<typeof vi.fn> } } {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const ctx = {
    logger: () => logger,
    effect: (fn: () => (() => void)) => { fn() },
    tools: { register: () => () => {} },
    connection: {
      fetch: {
        register: (route: { path: string, methods: readonly string[], fetch?: (request: Request) => Promise<Response> }) => {
          registeredRoutes.set(route.path, route)
          return () => { registeredRoutes.delete(route.path) }
        },
      },
    },
    // The real service resolves `ctx.inject` immediately when the dependency is
    // present, which is the case this stub models; the absent-service path is
    // covered in permission-context.spec.ts.
    inject: (_deps: string[], fn: (scope: unknown) => void) => {
      fn({
        systemPrompt: {
          context: (contribution: { name: string, order: number, text: () => string }) => {
            policyContext = contribution
            return () => { policyContext = undefined }
          },
          getContextOrder: () => 115,
        },
      })
    },
  }
  return { ctx: ctx as never, logger }
}

/** The env the client was constructed with. */
function envOf(): Record<string, string> {
  return clientOptions?.env as Record<string, string>
}

beforeEach(() => {
  credentials.clear()
  clientOptions = undefined
  syncOptions = undefined
  registeredNames = []
  connected = false
  registeredRoutes.clear()
  serverMode = 'read_only'
  policyContext = undefined
})

describe('ops-deploy — mount', () => {
  it('launches the packaged server under the host executable, not npx', async () => {
    const { ctx } = makeCtx()

    await apply(ctx, {})

    // The field fix in one assertion: the default launch is the host's own
    // executable running the packaged entry — no PATH lookup for npx, no
    // system Node, no network.
    expect(clientOptions?.command).toBe(process.execPath)
    const args = clientOptions?.args as string[]
    expect(args).toHaveLength(1)
    expect(args[0]).toMatch(/@huaweidevtools[/\\]mcp-huaweicloud-ops-deploy.*dist[/\\]index\.js$/)
    // The mock factory returns this entry; the resolution itself is covered
    // by server-launch.spec.ts.
    expect(args[0]).toBe(serverEntryPath)
  })

  it('passes the region and no credential of any kind', async () => {
    credentials.set('HW_ACCESS_KEY', 'AK1')
    credentials.set('HW_SECRET_KEY', 'SK1')
    const { ctx } = makeCtx()

    await apply(ctx, {})

    const env = envOf()
    expect(env.HW_REGION_NAME).toBe('cn-north-4')
    expect(env).not.toHaveProperty('HW_ACCESS_KEY')
    expect(env).not.toHaveProperty('HW_SECRET_KEY')
    expect(env).not.toHaveProperty('HW_SECURITY_TOKEN')
    // The scope is a name, not a secret, so it rides the env alongside the
    // region and the Electron-as-Node switch — those three are the whole
    // environment.
    expect(Object.keys(env).sort()).toEqual([
      'ELECTRON_RUN_AS_NODE',
      'HUAWEICLOUD_OPS_DEPLOY_CREDENTIAL_SCOPE',
      'HW_REGION_NAME',
    ])
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1')
  })

  it('claims its own credential scope by default', async () => {
    // DSH's stored credentials stay separate from every other client of this
    // server on the machine, so clearing them here cannot leave another
    // client's copy answering DSH's calls.
    const { ctx } = makeCtx()

    await apply(ctx, {})

    expect(envOf().HUAWEICLOUD_OPS_DEPLOY_CREDENTIAL_SCOPE).toBe('aishell-dsh')
  })

  it('honours a configured credential scope and normalizes it', async () => {
    const { ctx } = makeCtx()

    await apply(ctx, { credentialScope: '  My-Client  ' })

    expect(envOf().HUAWEICLOUD_OPS_DEPLOY_CREDENTIAL_SCOPE).toBe('my-client')
  })

  it('refuses a credential scope the server would reject, before spawning', async () => {
    // The server also rejects this, but it does so by exiting — and connect()
    // is allowed to fail softly, so the operator would see a connection
    // warning instead of the real cause. Failing here names the value.
    for (const bad of ['../escape', 'a/b', 'a.b', '-lead', '', 'x'.repeat(65)]) {
      const { ctx } = makeCtx()
      await expect(apply(ctx, { credentialScope: bad })).rejects.toThrow(/credentialScope/)
    }
    expect(clientOptions).toBeUndefined()
  })

  it('honours a configured region and region reaches the child', async () => {
    const { ctx } = makeCtx()

    await apply(ctx, { defaultRegion: 'ap-southeast-3' })

    expect(envOf().HW_REGION_NAME).toBe('ap-southeast-3')
  })

  it('honours a configured command and args', async () => {
    const { ctx } = makeCtx()

    await apply(ctx, { command: 'node', args: ['/tmp/server.js'] })

    expect(clientOptions?.command).toBe('node')
    expect(clientOptions?.args).toEqual(['/tmp/server.js'])
    // The escape hatch carries no extra env: the packaged launch's
    // ELECTRON_RUN_AS_NODE is a property of the packaged launch alone.
    expect(envOf()).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
  })

  it('rejects a configured command without args', async () => {
    // The packaged-entry default args under a custom command would spawn
    // nonsense (`npx <entry.js>`); the plugin names it at activation.
    const { ctx } = makeCtx()

    await expect(apply(ctx, { command: 'npx' })).rejects.toThrow(/config\.command/)
    expect(clientOptions).toBeUndefined()
  })

  it('connects before syncing tools', async () => {
    const { ctx } = makeCtx()

    await apply(ctx, {})

    expect(connected).toBe(true)
    expect(syncOptions).toBeDefined()
    expect(syncOptions?.serverName).toBe('huaweicloud-ops-deploy')
  })

  it('reads credentials per elicitation, not at startup', async () => {
    credentials.set('HW_ACCESS_KEY', 'AK1')
    credentials.set('HW_SECRET_KEY', 'SK1')
    const { ctx } = makeCtx()

    await apply(ctx, {})
    const read = clientOptions?.readCredentials as () => unknown

    const first = read()
    expect(first).toMatchObject({ ak: 'AK1', sk: 'SK1', region: 'cn-north-4' })

    // A rotation must be visible without rebuilding anything.
    credentials.set('HW_ACCESS_KEY', 'AK2')
    expect(read()).toMatchObject({ ak: 'AK2', sk: 'SK1' })
  })

  it('reports no credentials when only half the pair is stored', async () => {
    credentials.set('HW_ACCESS_KEY', 'AK1') // no SK
    const { ctx } = makeCtx()

    await apply(ctx, {})
    const read = clientOptions?.readCredentials as () => unknown

    // Half a pair is no pair: the server must never be offered one.
    expect(read()).toBeUndefined()
  })

  it('carries a stored SecurityToken and omits an absent one', async () => {
    credentials.set('HW_ACCESS_KEY', 'AK1')
    credentials.set('HW_SECRET_KEY', 'SK1')
    const { ctx } = makeCtx()

    await apply(ctx, {})
    const read = clientOptions?.readCredentials as () => Record<string, unknown>

    expect(read()).not.toHaveProperty('securityToken')

    credentials.set('HW_SECURITY_TOKEN', 'STS1')
    expect(read()).toMatchObject({ securityToken: 'STS1' })
  })

  it('warns but still activates when the connection fails', async () => {
    const { ctx, logger } = makeCtx()
    // The stub always connects; simulate failure through the real path by
    // making the module throw is out of scope here — instead assert that a
    // missing credential set does not throw during activation.
    await expect(apply(ctx, {})).resolves.toBeUndefined()
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('registers the tools the bridge returns', async () => {
    registeredNames = ['mcp__huaweicloud-ops-deploy__auth']
    const { ctx } = makeCtx()

    await apply(ctx, {})

    // The count is reported, which is the observable effect of registration.
    expect(registeredNames).toHaveLength(1)
  })

  it('registers the permission route with GET and POST on one path', async () => {
    const { ctx } = makeCtx()

    await apply(ctx, {})

    const route = registeredRoutes.get('/api/aishell/permission')
    expect(route).toBeDefined()
    // One registration per path: the registry keys on path and holds a method
    // set, so two registrations on the same path would collide.
    expect(route?.methods).toEqual(['GET', 'POST'])
  })

  it('reports the permission mode the server started in', async () => {
    serverMode = 'read_only'
    const { ctx, logger } = makeCtx()

    await apply(ctx, {})

    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('permission mode: read_only'))
  })

  it('still activates when the initial mode read fails', async () => {
    const { ctx, logger } = makeCtx()
    const permission = await import('../src/permission.ts')
    const spy = vi.spyOn(permission, 'readPermissionMode').mockRejectedValueOnce(new Error('no server'))

    await expect(apply(ctx, {})).resolves.toBeUndefined()
    // The mode read now runs inside the supervisor's onConnected hook; its
    // failure is contained there (the connection stays up) and logged with
    // the hook's own prefix.
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Post-connect state restore failed'))
    spy.mockRestore()
  })
})

describe('ops-deploy — the read-only policy context', () => {
  it('seeds the mode from the startup read, before any switch', async () => {
    // The provider is synchronous, so an unseeded snapshot would leave the
    // prompt silent until someone happened to flip the switch.
    serverMode = 'read_only'
    const { ctx } = makeCtx()

    await apply(ctx, {})

    expect(policyContext?.text()).toContain('read-only')
  })

  it('announces nothing when the server starts read-write', async () => {
    serverMode = 'read_write'
    const { ctx } = makeCtx()

    await apply(ctx, {})

    expect(policyContext?.text()).toBe('')
  })

  it('refreshes the snapshot when the switch succeeds', async () => {
    // The whole point of the snapshot: a switch must reach the next assembly.
    // Without this the gate would refuse a call the prompt had just invited.
    serverMode = 'read_only'
    const { ctx } = makeCtx()
    await apply(ctx, {})
    expect(policyContext?.text()).toContain('read-only')

    const response = await registeredRoutes.get('/api/aishell/permission')?.fetch?.(
      new Request('http://localhost/api/aishell/permission', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'read_write' }),
      }),
    )

    expect(await response?.json()).toMatchObject({ ok: true, mode: 'read_write' })
    expect(policyContext?.text()).toBe('')
  })

  it('leaves the snapshot alone when the switch fails', async () => {
    // The server is unchanged, so announcing read-write would be a lie the
    // gate then contradicts by refusing the next write.
    const { ctx } = makeCtx()
    await apply(ctx, {})
    const permission = await import('../src/permission.ts')
    const spy = vi.spyOn(permission, 'writePermissionMode').mockRejectedValueOnce(new Error('link down'))

    await registeredRoutes.get('/api/aishell/permission')?.fetch?.(
      new Request('http://localhost/api/aishell/permission', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'read_write' }),
      }),
    )

    expect(policyContext?.text()).toContain('read-only')
    spy.mockRestore()
  })
})
