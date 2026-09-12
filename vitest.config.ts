import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const resolve = (p: string): string => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@huaweicloud/aishell-dsh-credential-keyring': resolve('./packages/credentials/credential-keyring/src/index.ts'),
    },
  },
  test: {
    include: ['packages/**/tests/*.spec.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/**/src/**/*.ts'],
    },
  },
})
