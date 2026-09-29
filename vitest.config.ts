import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const resolve = (p: string): string => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      '@huaweicloud/aishell-dsh-credential-keyring': resolve('./packages/credentials/credential-keyring/src/index.ts'),
      // The root package does not depend on the credential store, but the test
      // setup must reach it to seal the keyring. Source, not `lib/`, so the
      // seal does not require a build first. The `/signer` subpath needs its
      // own entry: a plain string alias would match the prefix and swallow it.
      '@huaweicloud/aishell-dsh-credentials-store/signer': resolve('./packages/credentials-store/src/signer.ts'),
      '@huaweicloud/aishell-dsh-credentials-store': resolve('./packages/credentials-store/src/index.ts'),
    },
  },
  test: {
    include: ['packages/**/tests/*.spec.ts'],
    // Every test process starts here: the OS keyring is sealed and the
    // home-derived credential paths are redirected into a temp directory, so a
    // test cannot write the developer's real credentials. See vitest.setup.ts.
    setupFiles: ['./vitest.setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/**/src/**/*.ts'],
    },
  },
})
