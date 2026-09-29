/**
 * Build config for the aishell skill-manager plugin (host + client halves).
 *
 * Produces two artifacts:
 * 1. lib/index.js + lib/types/ — Node half (host plugin: catalog refresh,
 *    install/remove engine, aishell-catalog skill provider, aishellSkills
 *    Remote service).
 * 2. lib/client.js — Browser half: CJS closure-factory wrapped in
 *    `window.__ModuleLoader__.load({ id, factory: (require) => {...} })`,
 *    with platform modules as externals resolved by the shell's module table.
 *
 * Mirrors the output contract of aishell-credentials' tsdown.config.ts.
 */
import { defineConfig } from 'tsdown'

const PLATFORM_EXTERNALS = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client',
  '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
] as const

const isExternal = (s: string): boolean =>
  PLATFORM_EXTERNALS.some(p => s === p || s.startsWith(p + '/'))

// Host-half imports that must stay external: the host process owns one cordis
// and one copy of each dsh service package, and TypertRemoteService's
// `ctx instanceof Context` check requires the shared cordis class.
const HOST_EXTERNALS = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-skill',
  '@deepseek-ai/dsh-subprocess',
  '@deepseek-ai/dsh-typert-protocol',
] as const

const isHostExternal = (s: string): boolean =>
  HOST_EXTERNALS.some(p => s === p || s.startsWith(p + '/'))

const BANNER = `window.__ModuleLoader__.load({ id: "@huaweicloud/aishell-dsh-skill-manager", factory: (require) => {`
const FOOTER = 'return module.exports; } });'
const INTRO = 'var module = { exports: {} }; var exports = module.exports;'

export default defineConfig([
  {
    name: 'node',
    // Entry is the tsc project output, not src: the host half uses stage-3
    // decorators (@Remote) and Node 22 has no native support, so the emitted
    // JavaScript must come from tsc's decorator transform. `tsc -b` runs before
    // `build:bundle` in the root build script; clean stays off so this phase
    // cannot delete the tsc artifacts it consumes.
    entry: ['lib/types/index.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    external: isHostExternal,
  },
  {
    name: 'client',
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: true,
    external: isExternal,
    outputOptions: {
      entryFileNames: 'client.js',
      banner: BANNER,
      footer: FOOTER,
      intro: INTRO,
    },
  },
])
