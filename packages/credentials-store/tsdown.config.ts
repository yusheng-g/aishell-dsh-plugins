import { defineConfig } from 'tsdown'

/**
 * Build the credential store library: the index entry, the signer module,
 * plus the backend modules the index re-exports. ESM, Node platform, with
 * type declarations.
 */
export default defineConfig({
  entry: ['src/index.ts', 'src/signer.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: true,
  clean: true,
})
