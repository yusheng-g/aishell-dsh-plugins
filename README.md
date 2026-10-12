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
│           ├── package.json    @huaweidevtools/aishell-dsh-<name>, publishable, type: module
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
pnpm run build        # tsdown bundles, then tsc -b (types), then the aggregate patch
```

`build` runs the bundles **before** `tsc -b` on purpose. tsdown writes `lib/`
with `clean: true`, so running it last would delete the `lib/types/` tree that
`tsc -b` had just produced — and every manifest's `types` and
`exports[*].types` points there. `scripts/check-packages.mjs` (run in CI) packs
each package and fails if anything a manifest promises is missing from the
tarball, which is how that class of defect is caught before publish.

## Installing

```sh
# The whole set — one bundle row per plugin.
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base

# A single plugin, when you want to compose your own profile.
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-ops-deploy
```

Every plugin package declares its own `cordis.patch.yml` and a matching
`dsh.bundle` entry, so a package installed on its own is activated by the
loader rather than landing as an inert dependency.

## Publishing

```sh
git add -A && git commit
pnpm run bump:version 0.0.1-beta.1    # bump, rebuild, verify
git add -A && git commit -m "chore: bump version to 0.0.1-beta.1"
pnpm run publish:beta                 # pnpm -r publish --tag beta --publish-branch main
```

`bump:version` is a script rather than a documented command sequence because two
of its three steps fail silently: `pnpm -r version` also rewrites the private
root manifest unless the root is filtered out, and each client bundle bakes its
version in at build time, so a bump without a rebuild leaves the UI showing the
previous version while the manifest shows the new one.

Two constraints on publishing:

- **Publish with pnpm only.** The internal dependencies use the `workspace:`
  protocol, which only pnpm rewrites at pack time. `npm publish` would ship
  `workspace:*` verbatim and the packages would be uninstallable
  (`EUNSUPPORTEDPROTOCOL`). Each package's `prepublishOnly` refuses to run under
  npm and says so.
- **`--publish-branch main` is required** — pnpm's default publish branch is
  `master`, and publishing from any other branch is refused.

Use `--tag beta` while the version is a prerelease, so it does not become
`latest`.

## Adding a new plugin package

1. Create `packages/<group>/<pkg>/` with `package.json`, `tsconfig.json`, `src/index.ts`.
2. Package name: `@huaweidevtools/aishell-dsh-<name>`.
3. `peerDependencies`: declare the `@deepseek-ai/dsh-*` packages you inject.
4. Follow the plugin authoring guide: [docs/deepseek-harness-guide.zh.md](docs/deepseek-harness-guide.zh.md) §24.

## DSH version compatibility

DSH is in developer preview — APIs may break between releases. Every plugin package declares its `@deepseek-ai/dsh-*` dependencies (peer and dev alike) as:

```
>=0.2.0-0 <0.3.0-0
```

which admits the whole `0.2.x` line — including prereleases of `0.2.0` — and refuses `0.3.0` and up. Two consequences worth knowing:

- **A new `0.2.x` patch is admitted automatically.** `0.2.1`, `0.2.9`, and any future patch of the line need no manifest change.
- **A prerelease of a *later* patch is not.** semver only admits a prerelease when the range carries a comparator on that exact `major.minor.patch` with a prerelease of its own. `0.2.0-rc.1` unlocks the `0.2.0` tuple, so `0.2.1-rc.1` and `0.2.2-rc.1` fall outside. DSH ships `alpha → rc → stable` per patch, so when it opens a new patch's prerelease line the range has to be widened here — otherwise the plugins silently fail to activate on that build.

When upgrading DSH, run `pnpm run typecheck` to catch API changes.

## License

Apache License 2.0. See [LICENSE](LICENSE).
