# aishell-skill-manager

Installable-skill manager for Huawei Cloud AI Shell — migrated from the openagent `skill-manager` WASM plugin.

## What it does

- **Catalog refresh** — keeps `~/.agents/INSTALLABLE_SKILLS.json` synchronized from the upstream metadata repository (startup + periodic), with single-flight downloads bounded by a 60 s deadline, validation before any disk write, and atomic replacement. The upstream file format is frozen; this package adapts to it, never the reverse.
- **Install engine** — runs catalog `install_cmd`/`remove_cmd` through the `ctx.subprocess` seam under fixed security invariants: the command must be `npx`, URL-like arguments must be `https://` URLs on `gitcode.com` (schemeless `user@host:path` git remotes are rejected), argv is never shell-interpreted, execution has a 120 s deadline, and a post-run `SKILL.md` check verifies the command did what it claimed. Interrupted, failed, or crash-orphaned operations are compensated through a write-ahead journal (`~/.agents/.aishell-skill-manager/`): intents are recorded before the command runs, verified installs commit, and everything else rolls back — sweeping half-written folders and restoring pre-upgrade backups — at failure time and again at startup.
- **Skill-panel routes + settings panel** — five `ctx.connection.fetch` routes (`/api/aishell/skills/…`) serving a web Settings section that lists the catalog with per-row install/upgrade/remove and an expandable `SKILL.md` preview. This follows the repository guideline that third-party plugins use the connection fetch channel, not Typert Remotes. Catalog command strings never leave the host process; request cancels propagate to the engine and the catalog download.

## Model experience

Not-installed catalog skills are deliberately absent from the model-visible skill catalog: the agent only sees skills actually installed on this machine (discovered by `dsh-skill-filesystem`), so it never advertises or tries to load a capability whose scripts and resources are absent. Browsing and installing catalog skills is the user's settings-panel flow; the catalog itself never enters the prompt.

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `catalogUrl` | upstream metadata raw file | Catalog download URL |
| `catalogPath` | `~/.dsh/INSTALLABLE_SKILLS.json` | Local catalog file |
| `skillsDir` | `~/.dsh/skills` | Install target directory |
| `refreshIntervalMinutes` | `15` | Periodic refresh; `0` = startup only |

The `npx` command allowlist and the `gitcode.com` origin allowlist are security invariants and are deliberately not configurable.

## Architecture notes

- **No skill-registry footprint**: the plugin injects only `subprocess` and `connection`. Installs land in `~/.dsh/skills` — the harness home's user root, which `dsh-skill-filesystem` already watches — so installed skills appear in the model catalog through the standard filesystem provider with no bridging code.
- **Two-phase installs**: the `skills` CLI has one fixed global target (`~/.agents/skills`, not configurable), so the catalog command stages there and the engine relocates the verified folder into the configured skills directory — same-filesystem rename with a cross-filesystem copy fallback, sweeping any stale target bytes first. The staging directory stays outside the panel's worldview: only relocated folders count as installed.
- **Browser↔Host channel**: the panel calls the authenticated `ctx.connection.fetch` routes with document-relative paths (`api/aishell/skills/…`); the serving origin carries the auth cookie and the connection bridge turns a browser cancel into `request.signal` on the host side.
- **Execution environment**: children run over the subprocess seam's `scrubbedParentEnv` base plus explicit `NPM_CONFIG_*` pass-through — merge semantics, not the original plugin's full replace. This matches the harness-wide child baseline (MCP servers, subagents) rather than a bespoke allowlist.
- **Transactional installs**: intents are journaled to a sibling of the skills directory (`~/.dsh/.aishell-skill-manager/pending/<name>` markers plus `backup/<name>` copies for upgrades), placed outside the roots the filesystem provider watches. Failure, cancellation, and crash recovery share one compensating path: unverified installs are swept from both the target and the CLI staging directory with the pre-upgrade backup restored, verified installs commit, and interrupted removes keep a still-working skill retryable while sweeping residue. Every recovery decision re-reads its marker under the per-name lock, so startup recovery races safely with user actions. The `skills` CLI's own `~/.agents/.skill-lock.json` is deliberately never touched — re-running its add/remove self-heals stale entries.

## Known Limitations and Deferred Work

- UI copy is hardcoded English, matching the sibling `aishell-credentials` section; locale dictionaries are deferred until the aishell client adopts them uniformly.
- Catalog refresh does not route through `dsh-http-proxy`; environments that need a proxy for `raw.gitcode.com` must export ambient proxy variables (which `scrubbedParentEnv` preserves).
- `skill_folder_md5` parity is pinned by golden vectors; an upstream format change is an external event to follow, not absorb.
- Non-URL argv tokens are not allowlisted: a poisoned catalog can still swap the `npx` package (`npx -y <arbitrary-package> …`). A token allowlist (known flags plus the entry's own skill name) was evaluated and deferred until the upstream `skills` CLI flag surface stabilizes.
- Install commands write folders in one near-atomic copy (measured < 1 ms between `SKILL.md` and its siblings) and the filesystem provider debounces 200 ms, but a crash inside that window can still expose a transient partial folder until the next startup recovery sweeps it.
- A crash between command success and the `verified` journal write rolls back a functionally complete install; the user re-runs it. Transaction correctness is preferred over preserving uncommittable state.
- Failed operations can leave stale entries in the CLI-owned `~/.agents/.skill-lock.json`; the host never edits that frozen external format.
- A skill installed by hand with the `skills` CLI lands in the staging directory only: it is model-visible (the filesystem provider watches `~/.agents/skills` too) but absent from the panel until a panel install adopts the staged folder.
- With the same skill name in both user roots, the filesystem provider's user-dsh rank (400) shadows user-agents (500): the panel-installed copy in `~/.dsh/skills` wins.
- The CLI's lockfile tracks names, not install locations: a panel remove clears the lock entry even though the panel's copy never occupied the staging directory.

## Tests

```sh
pnpm vitest run packages/aishell-skill-manager
```

Golden MD5 vectors were computed with openagent-go's `FolderMD5`; the end-to-end catalog parity check (110/125 direct matches, remainder = catalog-generation lag) was verified against the production catalog during migration.
