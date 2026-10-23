/**
 * Browser-side permission route and mode bridge.
 *
 * What matters here:
 *
 *   1. A malformed request is rejected; a valid one reaches the server.
 *   2. A failure is reported in the body, not thrown — the chip renders
 *      whatever comes back, so an unreachable server has to be expressible.
 *   3. The response validator refuses to invent a mode. Getting this wrong in
 *      the permissive direction would make a broken connection look like a
 *      working lock, which is the one failure that must not happen silently.
 */

import { describe, it, expect, beforeEach } from 'vitest'

/** Minimal MCP client stub recording the requests it is asked to make. */
interface StubClient {
  request: (params: { method: string, params?: unknown }, schema: { '~standard': { validate: (v: unknown) => unknown } }) => Promise<unknown>
}

/** Requests the stub client received. */
let calls: Array<{ method: string, params?: unknown }> = []
/** Response the stub client resolves with, or an error to reject with. */
let reply: unknown = { mode: 'read_only', default: 'read_only', writable: false }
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

const { createPermissionRoutes, PERMISSION_PATH } = await import('../src/permission-route.ts')
const { readPermissionMode, writePermissionMode, PERMISSION_MODES } = await import('../src/permission.ts')

beforeEach(() => {
  calls = []
  reply = { mode: 'read_only', default: 'read_only', writable: false }
  failWith = undefined
})

describe('permission-route — GET', () => {
  it('returns the mode the server reports', async () => {
    const routes = createPermissionRoutes({ client: () => stubClient })
    const body = await (await routes.get()).json() as Record<string, unknown>
    expect(body).toMatchObject({ ok: true, mode: 'read_only', writable: false })
    expect(calls[0]?.method).toBe('permission/get_mode')
  })

  it('reports a disconnected server in the body rather than throwing', async () => {
    const routes = createPermissionRoutes({ client: () => undefined })
    const response = await routes.get()
    const body = await response.json() as Record<string, unknown>
    expect(body.ok).toBe(false)
    expect(String(body.error)).toContain('not connected')
    // The failure must not name a mode at all. Reporting `mode: 'read_only'`
    // here would render as a working, locked-down switch when the link is
    // broken — the client would have no way to tell "safe" from "unknown".
    expect(body).not.toHaveProperty('mode')
    expect(body).not.toHaveProperty('writable')
    expect(body).not.toHaveProperty('default')
  })

  it('reports a protocol failure without throwing, and without inventing a mode', async () => {
    failWith = new Error('Method not found')
    const routes = createPermissionRoutes({ client: () => stubClient })
    const body = await (await routes.get()).json() as Record<string, unknown>
    expect(body.ok).toBe(false)
    expect(String(body.error)).toContain('Method not found')
    expect(body).not.toHaveProperty('mode')
  })
})

describe('permission-route — POST', () => {
  /** Build a POST request carrying `body`. */
  function post(body: unknown): Request {
    return new Request('http://localhost/api/aishell/permission', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('applies a valid mode and reports the change', async () => {
    reply = { mode: 'read_write', previous: 'read_only', changed: true }
    const notified: string[] = []
    const routes = createPermissionRoutes({ client: () => stubClient, notifyChanged: (m) => notified.push(m) })

    const body = await (await routes.set(post({ mode: 'read_write' }))).json() as Record<string, unknown>
    expect(body).toMatchObject({ ok: true, mode: 'read_write', previous: 'read_only', changed: true })
    expect(calls[0]).toEqual({ method: 'permission/set_mode', params: { mode: 'read_write' } })
    expect(notified).toEqual(['read_write'])
  })

  it('rejects an unknown mode with 400 and does not call the server', async () => {
    const routes = createPermissionRoutes({ client: () => stubClient })
    const response = await routes.set(post({ mode: 'write' }))
    expect(response.status).toBe(400)
    const body = await response.json() as Record<string, unknown>
    expect(body.ok).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('rejects a non-JSON body with 400', async () => {
    const routes = createPermissionRoutes({ client: () => stubClient })
    const response = await routes.set(new Request('http://localhost/x', { method: 'POST', body: 'not json' }))
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('reports a disconnected server on POST too', async () => {
    const routes = createPermissionRoutes({ client: () => undefined })
    const body = await (await routes.set(post({ mode: 'read_write' }))).json() as Record<string, unknown>
    expect(body.ok).toBe(false)
    expect(String(body.error)).toContain('not connected')
  })
})

describe('permission bridge — response validation', () => {
  it('accepts both known modes', async () => {
    for (const mode of PERMISSION_MODES) {
      reply = { mode, default: 'read_only', writable: mode === 'read_write' }
      await expect(readPermissionMode(stubClient as never)).resolves.toMatchObject({ mode })
    }
  })

  it('refuses an unknown mode instead of defaulting to a safe-looking one', async () => {
    // The failure that matters: a server answering garbage must not read as
    // "read-only", or a broken link would look like a working lock.
    reply = { mode: 'READONLY', default: 'read_only', writable: true }
    await expect(readPermissionMode(stubClient as never)).rejects.toThrow(/expected one of/)
  })

  it('refuses a response with no mode at all', async () => {
    reply = { writable: false }
    await expect(readPermissionMode(stubClient as never)).rejects.toThrow(/expected one of/)
  })

  it('sends the mode as a param when setting', async () => {
    reply = { mode: 'read_only', previous: 'read_write', changed: true }
    await writePermissionMode(stubClient as never, 'read_only')
    expect(calls[0]).toEqual({ method: 'permission/set_mode', params: { mode: 'read_only' } })
  })
})

it('exposes a route path the client half fetches document-relative', () => {
  // The chip fetches `api/aishell/permission`; the host registers
  // `/api/aishell/permission`. They must denote the same route.
  expect(PERMISSION_PATH).toBe('/api/aishell/permission')
  expect(PERMISSION_PATH.slice(1)).toBe('api/aishell/permission')
})