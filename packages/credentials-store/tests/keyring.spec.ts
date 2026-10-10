import { describe, it, expect, beforeEach, afterEach } from 'vitest'

// Mock @napi-rs/keyring via the test hook — vi.mock cannot intercept
// createRequire (the lazy-load path), so we inject the mock module directly.
const store = new Map<string, string>()

class MockEntry {
  constructor(
    private readonly service: string,
    private readonly account: string,
  ) {}

  private key(): string {
    return `${this.service}:${this.account}`
  }

  setPassword(value: string): void {
    store.set(this.key(), value)
  }

  getPassword(): string | null {
    return store.get(this.key()) ?? null
  }
  deletePassword(): void {
    store.delete(this.key())
  }
}

const { createCredentialsStore, KeyringBackend, FailoverStore, FingerprintBackend, MemoryBackend, __setKeyringModule } = await import('../src/index.ts')

// Inject the mock before any KeyringBackend is constructed.
__setKeyringModule({ Entry: MockEntry })

describe('createCredentialsStore — backend selection', () => {
  beforeEach(() => {
    store.clear()
  })

  it('returns a keyring-backed FailoverStore when the OS keyring is reachable', () => {
    const s = createCredentialsStore()
    expect(s).toBeInstanceOf(FailoverStore)
    // The primary inside the wrapper is a KeyringBackend — the reachable case
    // must still prefer the OS keyring, now behind the write-failover wrapper.
    expect(s.set('K', 'v')).toBeUndefined()
    expect(store.get('aishell-dsh:K')).toBe('v')
    expect(s.get('K')).toBe('v')
  })

  it('falls back to FingerprintBackend when KeyringBackend construction throws', () => {
    __setKeyringModule({
      Entry: class {
        constructor() { throw new Error('no secret service') }
      },
    })
    try {
      const s = createCredentialsStore()
      expect(s).toBeInstanceOf(FingerprintBackend)
    } finally {
      __setKeyringModule({ Entry: MockEntry })
    }
  })
})

describe('FailoverStore — keyring write failure (locked collection)', () => {
  /** Mock that reads fine but rejects every write — the locked-keyring shape. */
  let writeFails: boolean

  class LockMockEntry {
    constructor(
      private readonly service: string,
      private readonly account: string,
    ) {}

    private key(): string {
      return `${this.service}:${this.account}`
    }

    setPassword(value: string): void {
      if (writeFails) {
        throw new Error("Couldn't access platform storage: Secret Service: no result found")
      }
      store.set(this.key(), value)
    }

    getPassword(): string | null {
      return store.get(this.key()) ?? null
    }

    deletePassword(): void {
      if (writeFails) throw new Error('no result found')
      store.delete(this.key())
    }
  }

  beforeEach(() => {
    store.clear()
    writeFails = true
    __setKeyringModule({ Entry: LockMockEntry })
  })

  afterEach(() => {
    __setKeyringModule({ Entry: MockEntry })
  })

  it('reads through the keyring (locked reads null) — the construction probe passes', () => {
    const s = createCredentialsStore()
    expect(s).toBeInstanceOf(FailoverStore)
    expect(s.get('ABSENT')).toBeUndefined()
  })

  it('fails a locked-keyring write over to the fingerprint backend instead of throwing', () => {
    const s = createCredentialsStore()
    expect(() => s.set('HW_ACCESS_KEY', 'LTAIxxxx')).not.toThrow()
    // Landed in the fingerprint backend (sandboxed dir), not the keyring.
    expect(store.get('aishell-dsh:HW_ACCESS_KEY')).toBeUndefined()
    expect(s.get('HW_ACCESS_KEY')).toBe('LTAIxxxx')
    expect(s.has('HW_ACCESS_KEY')).toBe(true)
  })

  it('sticky failover: a later write does not hit the failing keyring again', () => {
    const s = createCredentialsStore()
    s.set('A', '1')
    // Keyring unlock mid-session: writes would now succeed — but failover is
    // sticky, so the value still goes to the fingerprint backend.
    writeFails = false
    s.set('B', '2')
    expect(store.get('aishell-dsh:B')).toBeUndefined()
    expect(s.get('B')).toBe('2')
  })

  it('delete clears both sides after failover', () => {
    const s = createCredentialsStore()
    s.set('A', '1')
    s.delete('A')
    expect(s.get('A')).toBeUndefined()
    expect(s.has('A')).toBe(false)
  })

  it('read-through sees a credential a previous session stored via failover', () => {
    // Session 1: keyring locked, save fails over to the fingerprint file.
    const s1 = createCredentialsStore()
    s1.set('HW_ACCESS_KEY', 'from-failover')
    // Session 2: fresh process, keyring still locked-but-readable.
    writeFails = true
    const s2 = createCredentialsStore()
    expect(s2.get('HW_ACCESS_KEY')).toBe('from-failover')
    expect(s2.has('HW_ACCESS_KEY')).toBe(true)
  })

  it('a locked-keyring delete (save route deletes first) fails over instead of throwing', () => {
    const s = createCredentialsStore()
    // The save route's shape: delete the old set, then write the new one.
    expect(() => s.delete('HW_ACCESS_KEY')).not.toThrow()
    expect(() => s.set('HW_ACCESS_KEY', 'new-ak')).not.toThrow()
    expect(s.get('HW_ACCESS_KEY')).toBe('new-ak')
    // Delete tripped the failover, so the write never touched the keyring.
    expect(store.get('aishell-dsh:HW_ACCESS_KEY')).toBeUndefined()
  })

  it('a successful keyring write purges the fallback copy of that account', () => {
    const s1 = createCredentialsStore()
    s1.set('A', 'failover-value')
    // Session 2: keyring now writable; the same account is stored directly.
    writeFails = false
    const s2 = createCredentialsStore()
    s2.set('A', 'keyring-value')
    // The stale failover copy is gone, so a later keyring miss reads absent
    // rather than resurfacing the old value.
    expect(s2.get('A')).toBe('keyring-value')
    store.clear()
    expect(s2.get('A')).toBeUndefined()
  })
})

describe('KeyringBackend — get/set/delete/has', () => {
  beforeEach(() => {
    store.clear()
  })

  function makeStore(service = 'aishell-dsh'): KeyringBackend {
    return new KeyringBackend({ service })
  }

  it('get returns undefined for an absent account', () => {
    const ks = makeStore()
    expect(ks.get('ABSENT')).toBeUndefined()
  })

  it('set then get returns the value', () => {
    const ks = makeStore()
    ks.set('HW_ACCESS_KEY', 'LTAIxxxx')
    expect(ks.get('HW_ACCESS_KEY')).toBe('LTAIxxxx')
  })

  it('set rejects an empty value', () => {
    const ks = makeStore()
    expect(() => ks.set('EMPTY', '')).toThrow('non-empty')
  })

  it('delete removes the value', () => {
    const ks = makeStore()
    ks.set('TEMP', 'secret')
    ks.delete('TEMP')
    expect(ks.get('TEMP')).toBeUndefined()
  })

  it('delete on absent is a no-op', () => {
    const ks = makeStore()
    expect(() => ks.delete('NOPE')).not.toThrow()
  })

  it('has reports presence correctly', () => {
    const ks = makeStore()
    expect(ks.has('HW_AK')).toBe(false)
    ks.set('HW_AK', 'val')
    expect(ks.has('HW_AK')).toBe(true)
    ks.delete('HW_AK')
    expect(ks.has('HW_AK')).toBe(false)
  })
})

describe('KeyringBackend — config', () => {
  beforeEach(() => {
    store.clear()
  })

  it('uses the default service name when config is empty', () => {
    const ks = new KeyringBackend()
    ks.set('TEST', 'val')
    expect(store.get('aishell-dsh:TEST')).toBe('val')
  })

  it('uses a custom service name', () => {
    const ks = new KeyringBackend({ service: 'custom-service' })
    ks.set('TEST', 'val')
    expect(store.get('custom-service:TEST')).toBe('val')
  })

  it('isolates entries by service name', () => {
    const ksA = new KeyringBackend({ service: 'service-a' })
    const ksB = new KeyringBackend({ service: 'service-b' })
    ksA.set('SHARED', 'from-a')
    ksB.set('SHARED', 'from-b')
    expect(ksA.get('SHARED')).toBe('from-a')
    expect(ksB.get('SHARED')).toBe('from-b')
  })
})

describe('MemoryBackend — get/set/delete/has', () => {
  it('round-trips a value and clears on delete', () => {
    const m = new MemoryBackend()
    expect(m.get('X')).toBeUndefined()
    m.set('X', 'v')
    expect(m.get('X')).toBe('v')
    expect(m.has('X')).toBe(true)
    m.delete('X')
    expect(m.has('X')).toBe(false)
  })

  it('rejects an empty value', () => {
    const m = new MemoryBackend()
    expect(() => m.set('X', '')).toThrow('non-empty')
  })
})

describe('FingerprintBackend — encrypted file round-trip', () => {
  // Use a temp dir per test to avoid polluting ~/.aishell-dsh
  let tmpHome: string

  beforeEach(() => {
    tmpHome = process.env.HOME ?? '/tmp'
    process.env.HOME = '/tmp/aishell-test-' + Math.random().toString(36).slice(2)
  })

  afterEach(() => {
    process.env.HOME = tmpHome
  })

  it('round-trips a value through the encrypted file', () => {
    const fp = new FingerprintBackend({ service: 'aishell-test' })
    expect(fp.get('AK')).toBeUndefined()
    fp.set('AK', 'LTAIxxxx')
    expect(fp.get('AK')).toBe('LTAIxxxx')
    expect(fp.has('AK')).toBe(true)
    fp.delete('AK')
    expect(fp.has('AK')).toBe(false)
  })

  it('persists across instances (same machine)', () => {
    const fp1 = new FingerprintBackend({ service: 'aishell-test' })
    fp1.set('SK', 'secret-sk')
    // New instance reads the same file
    const fp2 = new FingerprintBackend({ service: 'aishell-test' })
    expect(fp2.get('SK')).toBe('secret-sk')
  })

  it('rejects an empty value', () => {
    const fp = new FingerprintBackend({ service: 'aishell-test' })
    expect(() => fp.set('X', '')).toThrow('non-empty')
  })
})
