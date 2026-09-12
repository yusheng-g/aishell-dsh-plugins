# aishell-dsh-plugins

DSH (DeepSeek Harness) plugin packages for Huawei Cloud AI Shell.

## What is this

This repository hosts plugin packages that extend [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — an all-plugin Cordis agent harness. Each plugin package contributes tools, capability providers, commands, or profile bundles to the DSH runtime.

For the full DSH architecture and plugin authoring reference, see [docs/deepseek-harness-guide.zh.md](docs/deepseek-harness-guide.zh.md).

## Repository layout

```
aishell-dsh-plugins/
├── packages/
│   └── <group>/           capability group (credentials, llm, shell, commands, ...)
│       └── <pkg>/          one plugin package
│           ├── package.json    @huaweicloud/aishell-dsh-<name>, private, type: module
│           ├── tsconfig.json   extends ../../tsconfig.base.json
│           ├── src/
│           │   ├── index.ts    name, inject, apply, Config
│           │   └── types.ts    Session event / projection key declarations
│           ├── tests/          *.spec.ts behavior tests
│           └── README.md       Package API and extension points
├── docs/                  Developer documentation
├── scripts/               Repo tooling (commit message verifier)
├── package.json           Root workspace manifest
├── pnpm-workspace.yaml    Workspace: packages/*/*
├── tsconfig.base.json     Shared strict TS config
├── vitest.config.ts       Test runner config
├── lefthook.yml           Git hooks (lint staged, commit-msg)
└── .oxlintrc.json         Linter config
```

## Prerequisites

- Node.js `^22.19` or `>=24`
- pnpm `11` (`corepack enable && corepack prepare pnpm@11 --activate`)

## Getting started

```sh
pnpm install          # install dev dependencies
pnpm run typecheck    # tsc -b (all workspace packages)
pnpm run test         # vitest run
pnpm run lint         # oxlint
pnpm run build        # tsc -b (types) + tsdown (bundle: Host lib/index.js + Client lib/client.js)
```

## Adding a new plugin package

1. Create `packages/<group>/<pkg>/` with `package.json`, `tsconfig.json`, `src/index.ts`.
2. Package name: `@huaweicloud/aishell-dsh-<name>`.
3. `peerDependencies`: declare the `@deepseek-ai/dsh-*` packages you inject.
4. Follow the plugin authoring guide: [docs/deepseek-harness-guide.zh.md](docs/deepseek-harness-guide.zh.md) §24.

## DSH version compatibility

DSH is in developer preview — APIs may break between releases. Plugin packages declare `peerDependencies` ranges against published `@deepseek-ai/dsh-*` npm packages. When upgrading DSH, run `pnpm run typecheck` to catch API changes.

## License

Apache License 2.0. See [LICENSE](LICENSE).
