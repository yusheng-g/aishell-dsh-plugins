/**
 * aishell-deploy mount contract.
 *
 * The plugin registers its tools directly on the harness registry. What matters
 * here follows from that:
 *
 *   1. The 17 tools register, under `aishell__` names, with a JSON Schema the
 *      model can read.
 *   2. The credential source is the plugin's own store, read per call — a
 *      rotation applies to the next call with nothing rebuilt.
 *   3. The permission route and the policy context read the same module state
 *      the gate enforces, so the switch cannot describe a mode the tools do not
 *      honour.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { writeHuaweiCloud } from '@huaweidevtools/aishell-dsh-credentials-store/accounts'

/**
 * Backing map for the mocked store, keyed by entry name.
 *
 * The plugin reads through the shared bundle module, so a test plants values by
 * calling `writeHuaweiCloud(store, …)` — the same writer the credential form
 * uses. Planting raw entry names would test a layout nothing writes.
 */
const credentials = new Map<string, string>()

/** A store-shaped view over `credentials`, as `createCredentialsStore` returns. */
const store = {
  get: (account: string) => credentials.get(account),
  set: (account: string, value: string) => { credentials.set(account, value) },
  delete: (account: string) => { credentials.delete(account) },
  has: (account: string) => credentials.has(account),
}

vi.mock('@huaweidevtools/aishell-dsh-credentials-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@huaweidevtools/aishell-dsh-credentials-store')>()
  return {
    ...actual,
    createCredentialsStore: () => store,
  }
})

/** Definitions registered on the stubbed tool registry. */
let definitions: Array<{
  name: string
  description: string
  parameters: Record<string, unknown>
  timeoutMs?: number
  output: { schema: Record<string, unknown>, render: (args: unknown, value: unknown) => unknown }
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}> = []

/** Routes registered on the stubbed connection service, by path. */
const registeredRoutes = new Map<string, {
  methods: readonly string[]
  fetch?: (request: Request) => Promise<Response>
}>()

/** The policy contribution registered on the stubbed system prompt, if any. */
let policyContext: { name: string, order: number, text: () => string } | undefined
/** Scope names for which the tool registry reports nothing visible. */
let restrictedScopes = new Set<string>()
/** The workflow section registered on the stubbed system prompt, if any. */
let workflowSection: {
  name: string
  order: number
  interpolate?: boolean
  text: (args: { scope?: unknown }) => string
} | undefined
/** Event listeners registered through `ctx.on`. */
const listeners = new Map<string, Array<(...args: unknown[]) => void>>()

const { apply } = await import('../src/index.ts')
const modeModule = await import('../src/permission/mode.ts')

/** Minimal Context exposing only what apply() touches. */
function makeCtx(): { ctx: never, logger: { info: ReturnType<typeof vi.fn>, warn: ReturnType<typeof vi.fn>, error: ReturnType<typeof vi.fn> } } {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const ctx = {
    // `ctx.logger(name)` is a function returning a scoped logger; a stub that
    // made it a property would pass a different call shape than the real one.
    logger: () => logger,
    effect: (fn: () => (() => void)) => { fn() },
    tools: {
      // Scoped lookup, as the real registry provides: a scope in
      // `restrictedScopes` sees nothing, which models "registered globally,
      // restricted away for this agent" — the case the workflow section guards
      // on.
      get: (name: string, scope?: unknown) => {
        const label = (scope as { agent?: string } | undefined)?.agent
        if (label !== undefined && restrictedScopes.has(label)) return undefined
        return definitions.find(entry => entry.name === name)
      },
      register: (definition: (typeof definitions)[number]) => {
        definitions.push(definition)
        return () => { definitions = definitions.filter(entry => entry !== definition) }
      },
    },
    connection: {
      fetch: {
        register: (route: { path: string, methods: readonly string[], fetch?: (request: Request) => Promise<Response> }) => {
          registeredRoutes.set(route.path, route)
          return () => { registeredRoutes.delete(route.path) }
        },
      },
    },
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const existing = listeners.get(event) ?? []
      listeners.set(event, [...existing, listener])
      return () => {
        listeners.set(event, (listeners.get(event) ?? []).filter(entry => entry !== listener))
      }
    },
    // The real service resolves `ctx.inject` immediately when the dependency is
    // present, which is the case this stub models.
    inject: (_deps: string[], fn: (scope: unknown) => void) => {
      fn({
        systemPrompt: {
          context: (contribution: { name: string, order: number, text: () => string }) => {
            policyContext = contribution
            return () => { policyContext = undefined }
          },
          section: (contribution: {
            name: string
            order: number
            interpolate?: boolean
            text: (args: { scope?: unknown }) => string
          }) => {
            workflowSection = contribution
            return () => { workflowSection = undefined }
          },
          getContextOrder: () => 115,
          getSectionOrder: () => 3100,
        },
      })
    },
  }
  return { ctx: ctx as never, logger }
}

/** Config as the loader supplies it: every field readable. */
function makeConfig(overrides: { region?: string, timeoutMs?: number } = {}): never {
  return {
    defaultRegion: { get: () => overrides.region ?? 'cn-north-4' },
    toolCallTimeoutMs: { get: () => overrides.timeoutMs ?? 60_000 },
  } as never
}

/** One registered definition by model-facing name. */
function tool(rawName: string) {
  const found = definitions.find(definition => definition.name === `aishell__${rawName}`)
  if (found === undefined) throw new Error(`tool ${rawName} was not registered`)
  return found
}

beforeEach(() => {
  credentials.clear()
  definitions = []
  registeredRoutes.clear()
  listeners.clear()
  policyContext = undefined
  workflowSection = undefined
  restrictedScopes = new Set()
  modeModule.resetMode()
})

describe('aishell-deploy — mount', () => {
  it('registers all 17 tools under the aishell namespace', () => {
    apply(makeCtx().ctx, makeConfig())

    expect(definitions).toHaveLength(17)
    for (const definition of definitions) {
      expect(definition.name).toMatch(/^aishell__[a-z_]+$/)
    }
    // The names a model will actually call.
    for (const expected of [
      'create_deployment', 'delete_deployment', 'update_networking', 'update_cost',
      'apiexplorer', 'openapi_request', 'terraform_examples_export',
      'list_existing_resources', 'provider_schema', 'terraform_install',
      'terraform_init', 'terraform_plan', 'terraform_apply', 'terraform_destroy',
      'terraform_refresh', 'terraform_state', 'terraform_import',
    ]) {
      expect(definitions.map(definition => definition.name)).toContain(`aishell__${expected}`)
    }
  })

  it('does not register auth — it belongs to aishell-credentials', () => {
    // Two tools answering "who am I authenticated as", one in each package, is
    // the split this move exists to remove.
    apply(makeCtx().ctx, makeConfig())
    expect(definitions.map(definition => definition.name)).not.toContain('aishell__auth')
  })

  it('publishes a JSON Schema, not the zod object it came from', () => {
    apply(makeCtx().ctx, makeConfig())

    const apply_ = tool('terraform_apply')
    // The model receives `parameters`; a zod instance serialized as `{}` is the
    // failure this asserts against.
    expect(apply_.parameters).toMatchObject({ type: 'object' })
    const properties = apply_.parameters.properties as Record<string, unknown>
    expect(Object.keys(properties)).toEqual(['deployment', 'env'])
  })

  it('declares required parameters, which the zod schemas mark', () => {
    apply(makeCtx().ctx, makeConfig())

    const create = tool('create_deployment')
    expect(create.parameters.required).toEqual(['deployment'])
  })

  it('gives every tool the configured timeout', () => {
    apply(makeCtx().ctx, makeConfig({ timeoutMs: 900_000 }))

    for (const definition of definitions) expect(definition.timeoutMs).toBe(900_000)
  })

  it('carries the description through verbatim', () => {
    apply(makeCtx().ctx, makeConfig())

    // The description is what the model decides to call from; truncating or
    // summarizing it here would silently change the tool's usability.
    expect(tool('delete_deployment').description).toContain('Refuses if the deployment still')
  })
})

describe('aishell-deploy — the credential source', () => {
  it('reads the pair from the plugin store, per call', async () => {
    writeHuaweiCloud(store, { ak: 'AK1', sk: 'SK1' })
    apply(makeCtx().ctx, makeConfig())

    const { readStoredCredentials } = await import('../src/credentials.ts')
    expect(readStoredCredentials()).toEqual({ ak: 'AK1', sk: 'SK1', region: 'cn-north-4' })

    // A rotation must be visible without rebuilding anything: nothing is cached.
    writeHuaweiCloud(store, { ak: 'AK2', sk: 'SK1' })
    expect(readStoredCredentials()).toMatchObject({ ak: 'AK2', sk: 'SK1' })
  })

  it('treats half a pair as no credentials', async () => {
    // The bundle refuses to hold half a pair, so this plants the malformed
    // record directly — the state a hand-edited or corrupt store could hold.
    writeHuaweiCloud(store, { ak: 'AK1', sk: 'SK1' })
    store.set('aishell-credential', Buffer.from(JSON.stringify({
      huaweicloud: { access_key: 'AK1' },
    })).toString('base64'))
    apply(makeCtx().ctx, makeConfig())

    const { readStoredCredentials } = await import('../src/credentials.ts')
    expect(readStoredCredentials()).toBeUndefined()
  })

  it('carries a stored SecurityToken and omits an absent one', async () => {
    writeHuaweiCloud(store, { ak: 'AK1', sk: 'SK1' })
    apply(makeCtx().ctx, makeConfig())

    const { readStoredCredentials } = await import('../src/credentials.ts')
    expect(readStoredCredentials()).not.toHaveProperty('securityToken')

    writeHuaweiCloud(store, { ak: 'AK1', sk: 'SK1', securityToken: 'STS1' })
    expect(readStoredCredentials()).toMatchObject({ securityToken: 'STS1' })
  })

  it('applies the configured region to every read', async () => {
    writeHuaweiCloud(store, { ak: 'AK1', sk: 'SK1' })
    apply(makeCtx().ctx, makeConfig({ region: 'ap-southeast-3' }))

    const { readStoredCredentials } = await import('../src/credentials.ts')
    expect(readStoredCredentials()?.region).toBe('ap-southeast-3')
  })

  it('drops the cached account identity when credentials change', () => {
    apply(makeCtx().ctx, makeConfig())

    // The listener is the whole interface between this package and
    // aishell-credentials; if it is not wired, a rotated credential keeps being
    // recorded under the previous account.
    expect(listeners.get('aishell/credentials-updated')).toHaveLength(1)
  })
})

describe('aishell-deploy — the permission route', () => {
  it('registers GET and POST on one path', () => {
    apply(makeCtx().ctx, makeConfig())

    const route = registeredRoutes.get('/api/aishell/permission')
    expect(route).toBeDefined()
    // One registration per path: the registry keys on path and holds a method
    // set, so two would collide.
    expect(route?.methods).toEqual(['GET', 'POST'])
  })

  it('reports the mode the gate is enforcing', async () => {
    apply(makeCtx().ctx, makeConfig())

    const response = await registeredRoutes.get('/api/aishell/permission')?.fetch?.(
      new Request('http://localhost/api/aishell/permission', { method: 'GET' }),
    )
    expect(await response?.json()).toEqual({
      ok: true, mode: 'read_only', default: 'read_only', writable: false,
    })
  })

  it('applies a switch to the state the gate reads', async () => {
    // The property that matters: after this POST, `writesAllowed()` — which the
    // gate calls — must agree with what the chip now shows.
    apply(makeCtx().ctx, makeConfig())
    expect(modeModule.writesAllowed()).toBe(false)

    const response = await registeredRoutes.get('/api/aishell/permission')?.fetch?.(
      new Request('http://localhost/api/aishell/permission', {
        method: 'POST',
        body: JSON.stringify({ mode: 'read_write' }),
      }),
    )

    expect(await response?.json()).toMatchObject({ ok: true, mode: 'read_write', changed: true })
    expect(modeModule.writesAllowed()).toBe(true)
  })
})

describe('aishell-deploy — the read-only policy context', () => {
  it('announces read-only when the process starts read-only', () => {
    apply(makeCtx().ctx, makeConfig())
    expect(policyContext?.text()).toContain('read-only')
  })

  it('announces nothing when the process starts read-write', () => {
    // `''` drops the contribution: there is no "you may now write" line to go
    // stale.
    modeModule.setMode('read_write')
    apply(makeCtx().ctx, makeConfig())
    expect(policyContext?.text()).toBe('')
  })

  it('follows a switch, so the prompt cannot invite what the gate refuses', async () => {
    apply(makeCtx().ctx, makeConfig())
    expect(policyContext?.text()).toContain('read-only')

    await registeredRoutes.get('/api/aishell/permission')?.fetch?.(
      new Request('http://localhost/api/aishell/permission', {
        method: 'POST',
        body: JSON.stringify({ mode: 'read_write' }),
      }),
    )

    expect(policyContext?.text()).toBe('')
  })
})
describe('aishell-deploy — the workflow section', () => {
  it('registers under its own name, at the contributed-tools slot', () => {
    apply(makeCtx().ctx, makeConfig())

    expect(workflowSection?.name).toBe('aishell:deploy-workflow')
    // `MCP_SERVERS` is where the assembled prompt puts server-contributed tool
    // guidance. A section that landed elsewhere would be read as policy.
    expect(workflowSection?.order).toBe(3100)
  })

  it('is not interpolated', () => {
    // An unknown `{{` in a section's text makes assembly throw inside the agent
    // step, where nothing catches it and the turn dies.
    apply(makeCtx().ctx, makeConfig())
    expect(workflowSection?.interpolate).toBe(false)
  })

  it('renders while the tools are reachable', () => {
    apply(makeCtx().ctx, makeConfig())

    const text = workflowSection?.text({ scope: { agent: 'a1' } }) ?? ''
    // The ordering constraint the tool descriptions cannot express.
    expect(text).toContain('aishell__update_networking')
    expect(text).toContain('aishell__update_cost')
  })

  it('stays silent when the tools are restricted away', () => {
    // Guidance for tools the model cannot see invites it to try them. The
    // rendering scope is what distinguishes "not registered" from "registered
    // but not for this agent".
    apply(makeCtx().ctx, makeConfig())
    restrictedScopes.add('restricted')

    expect(workflowSection?.text({ scope: { agent: 'restricted' } })).toBe('')
    // And still renders for a scope that can see the tools, so the guard is
    // about visibility rather than about having been called with a scope.
    expect(workflowSection?.text({ scope: { agent: 'other' } })).not.toBe('')
  })

  it('stays silent when the tools were never registered', () => {
    apply(makeCtx().ctx, makeConfig())
    definitions = []

    expect(workflowSection?.text({ scope: undefined })).toBe('')
  })

  it('names every tool by the name the model calls', () => {
    // A guide that names `terraform_apply` when the model must call
    // `aishell__terraform_apply` sends it to a tool that does not exist.
    apply(makeCtx().ctx, makeConfig())
    const text = workflowSection?.text({ scope: undefined }) ?? ''

    for (const raw of [
      'create_deployment', 'update_networking', 'update_cost', 'apiexplorer',
      'terraform_init', 'terraform_plan', 'terraform_apply', 'terraform_destroy',
      'terraform_refresh', 'terraform_state', 'terraform_import',
    ]) {
      expect(text).toContain(`aishell__${raw}`)
    }
    // And never the bare spelling, which no tool answers to.
    expect(text).not.toMatch(/(?<!aishell__)terraform_apply/)
  })
})
