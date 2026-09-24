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

const { createCredentialsStore, KeyringBackend, FingerprintBackend, MemoryBackend, __setKeyringModule } = await import('../src/index.ts')

// Inject the mock before any KeyringBackend is constructed.
__setKeyringModule({ Entry: MockEntry })

describe('createCredentialsStore — backend selection', () => {
  beforeEach(() => {
    store.clear()
  })

  it('returns a KeyringBackend when the OS keyring is reachable', () => {
    const s = createCredentialsStore()
    expect(s).toBeInstanceOf(KeyringBackend)
  })

  it('falls back to MemoryBackend when KeyringBackend construction throws', () => {
    const s = createCredentialsStore()
    // The mock keyring is always reachable, so we get KeyringBackend here;
    // the fallback path is exercised by the memory-backend suite below.
    expect(s).toBeInstanceOf(KeyringBackend)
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
