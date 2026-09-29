# aishell-skill-manager

Installable-skill manager for Huawei Cloud AI Shell — migrated from the openagent `skill-manager` WASM plugin.

## What it does

- **Catalog refresh** — keeps `~/.agents/INSTALLABLE_SKILLS.json` synchronized from the upstream metadata repository (startup + periodic), with single-flight downloads, validation before any disk write, and atomic replacement. The upstream file format is frozen; this package adapts to it, never the reverse.
- **Install engine** — runs catalog `install_cmd`/`remove_cmd` through the `ctx.subprocess` seam under fixed security invariants: the command must be `npx`, URL-like arguments must stay on `gitcode.com`, argv is never shell-interpreted, execution has a 120 s deadline, and a post-run `SKILL.md` check verifies the command did what it claimed.
- **`aishellSkills` Remote + settings panel** — a web Settings section listing the catalog with per-row install/upgrade/remove and an expandable `SKILL.md` preview. Catalog command strings never leave the host process.

## Model experience

Not-installed catalog skills are deliberately absent from the model-visible skill catalog: the agent only sees skills actually installed on this machine (discovered by `dsh-skill-filesystem`), so it never advertises or tries to load a capability whose scripts and resources are absent. Browsing and installing catalog skills is the user's settings-panel flow; the catalog itself never enters the prompt.

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `catalogUrl` | upstream metadata raw file | Catalog download URL |
| `catalogPath` | `~/.agents/INSTALLABLE_SKILLS.json` | Local catalog file |
| `skillsDir` | `~/.agents/skills` | Install target directory |
| `refreshIntervalMinutes` | `1440` | Periodic refresh; `0` = startup only |

The `npx` command allowlist and the `gitcode.com` origin allowlist are security invariants and are deliberately not configurable.

## Architecture notes

- **No skill-registry footprint**: the plugin injects only `subprocess`. Installs write into `~/.agents/skills`, which `dsh-skill-filesystem` already watches, so installed skills appear in the model catalog through the standard filesystem provider with no bridging code.
- **Remote contribution is hand-written** (`src/client/wire.ts`) where generated clients use typert codegen; this repository does not run the generator. Wire values are validated at the boundary with local parse functions.
- **Execution environment**: children run over the subprocess seam's `scrubbedParentEnv` base plus explicit `NPM_CONFIG_*` pass-through — merge semantics, not the original plugin's full replace. This matches the harness-wide child baseline (MCP servers, subagents) rather than a bespoke allowlist.

## Known Limitations and Deferred Work

- UI copy is hardcoded English, matching the sibling `aishell-credentials` section; locale dictionaries are deferred until the aishell client adopts them uniformly.
- Catalog refresh does not route through `dsh-http-proxy`; environments that need a proxy for `raw.gitcode.com` must export ambient proxy variables (which `scrubbedParentEnv` preserves).
- `skill_folder_md5` parity is pinned by golden vectors; an upstream format change is an external event to follow, not absorb.

## Tests

```sh
pnpm vitest run packages/aishell-skill-manager
```

Golden MD5 vectors were computed with openagent-go's `FolderMD5`; the end-to-end catalog parity check (110/125 direct matches, remainder = catalog-generation lag) was verified against the production catalog during migration.
