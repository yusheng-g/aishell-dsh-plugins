/**
 * Machine-fingerprint-bound encrypted file backend.
 *
 * When the OS keyring is unavailable (headless Linux, Docker, no keyring
 * daemon), credentials are encrypted with a key derived from the machine UUID
 * (node-machine-id) via scrypt, then AES-256-GCM. File format:
 * [12B nonce][16B tag][ciphertext...].
 *
 * The key never touches disk; the ciphertext is useless on a different machine.
 * Same-user-same-machine is trusted. VM cloning copies the machine UUID — a
 * known limitation, not a security hole.
 *
 * Ported from mcp-huaweicloud-ops-deploy/src/auth/fingerprint.ts.
 */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import machineIdModule from 'node-machine-id'
import type { CredentialsStore, CredentialsStoreConfig } from '../index.ts'

const machineIdSync: () => string = machineIdModule.machineIdSync

const SALT = 'aishell-dsh/credentials/v1'
const KEY_LEN = 32 // AES-256
const NONCE_LEN = 12 // GCM standard (96-bit nonce)
const TAG_LEN = 16 // 128-bit auth tag

/** Derive a 32-byte key from the machine UUID via scrypt. */
function deriveKey(): Buffer {
  const machineId = machineIdSync()
  return scryptSync(machineId, SALT, KEY_LEN)
}

/** Encrypt plaintext → [nonce][tag][ciphertext] as a Buffer. */
function fingerprintEncrypt(plaintext: string): Buffer {
  const key = deriveKey()
  const nonce = randomBytes(NONCE_LEN)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([nonce, tag, ciphertext])
}

/** Decrypt [nonce][tag][ciphertext] → plaintext. Throws on tamper/wrong machine. */
function fingerprintDecrypt(data: Buffer): string {
  if (data.length < NONCE_LEN + TAG_LEN) {
    throw new Error('credentials file corrupted (too short)')
  }
  const key = deriveKey()
  const nonce = data.subarray(0, NONCE_LEN)
  const tag = data.subarray(NONCE_LEN, NONCE_LEN + TAG_LEN)
  const ciphertext = data.subarray(NONCE_LEN + TAG_LEN)
  const decipher = createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  return plaintext.toString('utf8')
}

/**
 * Resolve the directory holding the encrypted credentials file.
 *
 * Priority: an explicit `config.credentialsDir` override → the host's
 * `DSH_HOME` (so credentials live alongside the rest of that host's data —
 * `~/.aishell/credentials` for the desktop app, `~/.dsh/credentials` for the
 * dsh CLI) → a standalone `~/.aishell-dsh` fallback for headless / library
 * use where no DSH host is involved.
 *
 * The `service` config still names the keyring service (and the fallback
 * directory name when neither `credentialsDir` nor `DSH_HOME` is set).
 */
function resolveCredentialsDir(config: CredentialsStoreConfig): string {
  if (config.credentialsDir !== undefined) return config.credentialsDir
  const dshHome = process.env.DSH_HOME
  if (dshHome !== undefined && dshHome.trim() !== '') return join(dshHome, 'credentials')
  const dirName = config.service ?? 'aishell-dsh'
  return join(homedir(), `.${dirName}`)
}

/**
 * Encrypted-file {@link CredentialsStore}. Each account is one entry in a
 * single JSON map, encrypted as one file under the resolved credentials
 * directory (`$DSH_HOME/credentials/credentials.enc` by default).
 *
 * Construction probes the machine ID + crypto — if `node-machine-id` cannot
 * resolve a UUID, construction throws and the factory falls back to
 * {@link MemoryBackend}.
 */
export class FingerprintBackend implements CredentialsStore {
  private readonly filePath: string
  private readonly fileDir: string

  constructor(config: CredentialsStoreConfig = {}) {
    this.fileDir = resolveCredentialsDir(config)
    this.filePath = join(this.fileDir, 'credentials.enc')
    // Probe: deriveKey exercises node-machine-id. If it throws, the factory
    // falls back to MemoryBackend.
    deriveKey()
  }

  /**
   * Load + decrypt the file into a fresh map. Not cached — credentials are
   * read, used, and dropped so plaintext does not linger in memory between
   * operations. The file I/O + scrypt decrypt per call is acceptable: this is
   * not a hot path (once per chat request, not per token).
   */
  private load(): Map<string, string> {
    if (!existsSync(this.filePath)) return new Map()
    try {
      const encrypted = readFileSync(this.filePath)
      const plaintext = fingerprintDecrypt(encrypted)
      return new Map(Object.entries(JSON.parse(plaintext) as Record<string, string>))
    } catch {
      // Corrupted or wrong machine — treat as empty.
      return new Map()
    }
  }

  /** Encrypt + write the map to disk with owner-only permissions. */
  private persist(entries: Map<string, string>): void {
    const plaintext = JSON.stringify(Object.fromEntries(entries))
    mkdirSync(this.fileDir, { recursive: true, mode: 0o700 })
    // Write owner-only (0600); on platforms that ignore the mode (Windows)
    // the file is still encrypted, and ACLs inherit from the profile dir.
    writeFileSync(this.filePath, fingerprintEncrypt(plaintext), { mode: 0o600 })
  }

  get(account: string): string | undefined {
    return this.load().get(account)
  }

  set(account: string, value: string): void {
    if (value.length === 0) throw new Error('credential value must be non-empty')
    const entries = this.load()
    entries.set(account, value)
    this.persist(entries)
  }

  delete(account: string): void {
    const entries = this.load()
    if (entries.delete(account)) {
      this.persist(entries)
    }
  }

  has(account: string): boolean {
    return this.load().has(account)
  }
}
