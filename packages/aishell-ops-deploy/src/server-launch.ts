/**
 * Resolve how the MCP server is launched.
 *
 * The default used to be `npx -y <package>@beta`, which quietly required three
 * things of the user's machine: a system Node, an npm-installed `npx` on
 * PATH, and network access for the first download. Field machines have none
 * of them reliably (a 2026-10 test machine carried apt's nodejs 18 and no
 * npm at all — engines `>=20` unmet and no launcher either), and the failure
 * surfaced as one soft warning and a permanently greyed permission switch.
 *
 * The offline distribution already ships everything the server needs: the
 * payload preinstaller installs this plugin *and its dependencies* into the
 * profile's `node_modules` (`nodeLinker: hoisted`), and the host process
 * itself is a Node runtime — in the desktop app, `process.execPath` is the
 * Electron binary and `ELECTRON_RUN_AS_NODE=1` turns a child of it into a
 * plain Node (the same mechanism the official `desktopNodeEnvironment()` and
 * the preinstaller's `run()` use; embedded Node is 22.x, well past the
 * server's `engines >=20`). So the default launch is now:
 *
 *   command: process.execPath
 *   args:   [<profile>/node_modules/@huaweidevtools/mcp-huaweicloud-ops-deploy/<bin>]
 *   env:    ELECTRON_RUN_AS_NODE=1
 *
 * `ELECTRON_RUN_AS_NODE` is not in the SDK transport's default inherited set
 * (HOME/LOGNAME/PATH/SHELL/TERM/USER), so it must be passed explicitly; a
 * real Node ignores it, which keeps the CLI deployment on the same code path.
 *
 * The server is resolved as a *dependency of this plugin* — `createRequire`
 * from this module's own URL reaches it through the same node_modules walk
 * that loaded this plugin, with no PATH lookup and no version drift: the
 * exact tgz the payload pinned. `config.command`/`config.args` remain the
 * explicit override (the npx escape hatch for debugging), passed through
 * untouched.
 *
 * Resolution failure is reported, never papered over: falling back to `npx`
 * would resurrect the exact failure this module exists to fix, on the
 * machines least able to diagnose it. The error says what was looked for,
 * where, and how to work around it.
 *
 * @module @huaweidevtools/aishell-dsh-ops-deploy/server-launch
 */

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** The npm package this plugin launches as a stdio MCP server. */
export const MCP_SERVER_PACKAGE = '@huaweidevtools/mcp-huaweicloud-ops-deploy'
/**
 * Exact server version this plugin depends on (and that the offline payload
 * pins). Exact, not a dist-tag: a moving `beta`/`latest` reference would
 * resolve against the registry at install time, which is precisely the
 * network dependency the payload exists to eliminate.
 *
 * `0.0.1` is the release line and is byte-identical to the last `beta`
 * (0.0.1-beta.9) apart from the version field — the elicitation, permission,
 * and credential-scope paths this plugin uses are unchanged between them, and
 * 0.0.1 carries no dependency delta. The later 0.0.2+ releases add an HTTP
 * transport mode this plugin does not use (stdio only) plus a new
 * `@modelcontextprotocol/node` dependency; move the pin when a release the
 * plugin actually needs ships, keeping it in step with the offline payload's
 * tgz and `dependencies` in package.json.
 */
export const MCP_SERVER_VERSION = '0.0.1'
/** Entry file inside the server package when its `bin` field names none. */
const DEFAULT_ENTRY = 'dist/index.js'

/** How the server is to be launched. */
export interface ServerLaunch {
  /** Executable to spawn. */
  readonly command: string
  /** Arguments for the executable. */
  readonly args: readonly string[]
  /**
   * Extra environment for the child. Merged over the transport's default
   * inherited set; never carries a credential.
   */
  readonly env: Record<string, string>
}

/** Resolve the server launch from an installed package's manifest. */
interface ResolvedManifest {
  /** Directory containing the resolved `package.json` (the package root). */
  readonly dir: string
  /** The manifest's `bin` field, shape-checked by {@link entryOf}. */
  readonly bin: unknown
}

/** Resolves the server's manifest through Node's resolution, from this plugin. */
type ServerManifestResolver = (pkg: string) => ResolvedManifest

/**
 * Resolve the default launch.
 *
 * @param resolveManifest - resolves a package's `package.json` to its root
 *        directory and `bin` field; injectable so tests can fake an install.
 *        Defaults to Node's own resolution through this plugin's location.
 * @param execPath - executable that runs the host process; injectable for
 *        tests. Defaults to `process.execPath`.
 * @returns the launch for the packaged server.
 * @throws when the server package is not resolvable from this plugin's
 *         location, or its `bin` field names no usable entry. The message
 *         names the package and the `config.command` escape hatch — a
 *         missing package is the offline-install-did-not-run case, and the
 *         operator needs the remedy, not a stack trace.
 */
export function resolveServerLaunch(
  resolveManifest: ServerManifestResolver = defaultResolveManifest,
  execPath: string = process.execPath,
): ServerLaunch {
  const { dir, bin } = resolveManifest(MCP_SERVER_PACKAGE)
  return {
    command: execPath,
    args: [join(dir, entryOf(bin))],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  }
}

/** Read the server's `package.json` through Node's resolution, from here. */
function defaultResolveManifest(pkg: string): ResolvedManifest {
  const require = createRequire(import.meta.url)
  try {
    const pkgJson = require.resolve(`${pkg}/package.json`)
    // One synchronous JSON read; `require` of JSON is the ESM-sanctioned way.
    const manifest = require(pkgJson) as { bin?: unknown }
    return { dir: dirname(pkgJson), bin: manifest.bin }
  } catch (error) {
    // The named-package message is rewritten, not wrapped: the raw
    // ERR_MODULE_NOT_FOUND text points at this plugin's file tree, which is
    // where the lookup *started*, not what went missing. What the operator
    // needs is the remedy for the one real cause — the offline payload did
    // not install the server beside this plugin — plus the escape hatch.
    throw new Error(
      `aishell-ops-deploy: 打包的 MCP 服务器包 ${pkg} 无法定位（${error instanceof Error ? error.message : String(error)}）。` +
        `离线安装应把该服务器与本插件一起装进 profile 的 node_modules；` +
        `若为独立安装或调试场景，可在插件 config 中显式设置 command/args（例如 command: 'npx'）绕过打包路径。`,
    )
  }
}

/**
 * The server's entry file, relative to its package root, from `bin`.
 *
 * `bin` is a file path for single-binary packages and a map for multi-binary
 * ones; both spellings are handled, and a missing field falls back to the
 * known entry. A non-string value is an error rather than a guess: pointing
 * the spawn at a wrong file fails far away from the cause.
 *
 * @param bin - the manifest's `bin` value.
 * @returns the entry path relative to the package root.
 * @throws when `bin` is present but not a string or a string-valued map. The
 *         message carries the package context: a bare "names no string entry"
 *         would point at the manifest without saying whose.
 */
function entryOf(bin: unknown): string {
  if (bin === undefined) return DEFAULT_ENTRY
  if (typeof bin === 'string') return bin
  if (typeof bin === 'object' && bin !== null) {
    const first = Object.values(bin)[0]
    if (typeof first !== 'string') {
      throw new Error(`aishell-ops-deploy: ${MCP_SERVER_PACKAGE} 的 bin 字段没有可用的字符串入口`)
    }
    return first
  }
  throw new Error(
    `aishell-ops-deploy: ${MCP_SERVER_PACKAGE} 的 bin 字段类型为 ${typeof bin}，应为字符串或映射`,
  )
}
