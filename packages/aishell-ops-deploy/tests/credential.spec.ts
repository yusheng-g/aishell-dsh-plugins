/**
 * Browser-side credential reset route and its bridge to the MCP server.
 *
 * What matters here:
 *
 *   1. The route reaches the server's `credential/reset` and reports what it
 *      cleared — it does not invent a success.
 *   2. A failed reset is a failure with its own status. Unlike the permission
 *      route this is a one-shot action with no form to keep open, so there is
 *      no `{ ok: false }` 200 shape to preserve.
 *   3. The response validator refuses a malformed answer. Reporting "cleared"
 *      for a response that could not be read would be claiming a state nothing
 *      confirmed — the same mistake the permission bridge guards against.
 */

import { describe, it, expect, beforeEach } from 'vitest'

/** Minimal MCP client stub recording the requests it is asked to make. */
interface StubClient {
  request: (
    params: { method: string, params?: unknown },
    schema: { '~standard': { validate: (v: unknown) => unknown } },
  ) => Promise<unknown>
}

/** Requests the stub client received. */
let calls: Array<{ method: string, params?: unknown }> = []
/** Response the stub client resolves with, or an error to reject with. */
let reply: unknown = { scope: 'aishell-dsh', keychain: true, file: true, env_active: false }
let failWith: Error | undefined

const stubClient: StubClient = {
  request: async (params, schema) => {
    calls.push(params)
    if (failWith !== undefined) throw failWith
    // Run the real validator so the test exercises the schema, not just the call.
    const outcome = schema['~standard'].validate(reply) as { value?: unknown, issues?: unknown[] }
    if (outcome.issues !== undefined) throw new Error(JSON.stringify(outcome.issues))
    return outcome.value
  },
}

const { resetStoredCredentials, CREDENTIAL_RESET_PATH } = await import('../src/credential-route.ts')
const { resetCredentials } = await import('../src/credential.ts')

beforeEach(() => {
  calls = []
  reply = { scope: 'aishell-dsh', keychain: true, file: true, env_active: false }
  failWith = undefined
})

describe('credential-route — success', () => {
  it('calls credential/reset with no params and reports the result', async () => {
    const response = await resetStoredCredentials({ client: () => stubClient })

    expect(response.status).toBe(200)
    expect(calls).toEqual([{ method: 'credential/reset', params: {} }])
    expect(await response.json()).toMatchObject({
      ok: true,
      scope: 'aishell-dsh',
      keychain: true,
      file: true,
      env_active: false,
    })
  })

  it('carries env_active through rather than flattening it', async () => {
    // A server launched with HW_ACCESS_KEY in its own environment keeps
    // authenticating after a reset. Reporting a clean success would tell the
    // user their credentials are gone when they are not.
    reply = { scope: 'aishell-dsh', keychain: true, file: true, env_active: true }
    const response = await resetStoredCredentials({ client: () => stubClient })

    expect((await response.json() as { env_active: boolean }).env_active).toBe(true)
  })

  it('mounts under the authenticated /api fence', () => {
    expect(CREDENTIAL_RESET_PATH).toBe('/api/aishell/credentials/reset')
  })
})

describe('credential-route — failure', () => {
  it('reports 503 when the server is not connected', async () => {
    const response = await resetStoredCredentials({ client: () => undefined })

    expect(response.status).toBe(503)
    const body = await response.json() as { ok: boolean, error: string }
    expect(body.ok).toBe(false)
    expect(body.error).toContain('not connected')
    // Nothing was attempted, so nothing may be reported as cleared.
    expect(body).not.toHaveProperty('scope')
    expect(calls).toEqual([])
  })

  it('reports 502 with the server message when the method fails', async () => {
    // An older server answers "Method not found" here. Still a failure — the
    // credentials are still there — so it must not read as success.
    failWith = new Error('Method not found')
    const response = await resetStoredCredentials({ client: () => stubClient })

    expect(response.status).toBe(502)
    const body = await response.json() as { ok: boolean, error: string }
    expect(body.ok).toBe(false)
    expect(body.error).toContain('Method not found')
    expect(body).not.toHaveProperty('scope')
  })
})

describe('credential/reset response validator', () => {
  it('rejects an answer that is not shaped like a reset result', async () => {
    // Exercised through the bridge so the schema is the one the SDK would use.
    const malformed: unknown[] = [
      {},
      { scope: 'aishell-dsh' },
      { scope: 'aishell-dsh', keychain: true, file: true },
      { scope: 7, keychain: true, file: true, env_active: false },
      // A string where a boolean belongs is a failed answer, not a truthy one.
      { scope: 'aishell-dsh', keychain: 'true', file: true, env_active: false },
      null,
    ]
    for (const value of malformed) {
      reply = value
      await expect(resetCredentials(stubClient as never)).rejects.toThrow()
    }
  })

  it('accepts a well-formed answer', async () => {
    await expect(resetCredentials(stubClient as never)).resolves.toEqual({
      scope: 'aishell-dsh',
      keychain: true,
      file: true,
      env_active: false,
    })
  })
})
