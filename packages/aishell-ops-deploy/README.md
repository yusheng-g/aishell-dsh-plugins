# @huaweidevtools/aishell-dsh-ops-deploy

Mounts the [huaweicloud-ops-deploy](https://github.com/huawei-developers/mcp-huaweicloud-ops-deploy) MCP server onto DSH, giving every agent that carries this plugin Huawei Cloud infrastructure tools out of the box — Terraform deployment workflows, OpenAPI calls, resource inventory, and cost estimates.

## How it works

```
aishell-ops-deploy apply()
  → resolves the server package installed beside this plugin
    (dependency of this package, in the profile's node_modules)
  → launches: <host executable> <server entry>
    (env carries HW_REGION_NAME, the credential scope, and
     ELECTRON_RUN_AS_NODE for the desktop's Electron binary — never a secret)
  → MCP handshake → tools/list (18 tools)
  → tools registered on ctx.tools as mcp__huaweicloud-ops-deploy__<tool>
  → agent calls terraform_plan / openapi_request / list_existing_resources / ...

per tool call, the plugin's client proxy:
  → callTool with allowInputRequired (autoFulfill off)
  → the server asks for credentials via elicitation
  → the proxy answers from the credential store — no form, no environment
  → retries with inputResponses; the caller sees one ordinary tool result
```

The default launch needs nothing from the user's machine: no system Node, no
`npx` on PATH, no network. The host process itself is the Node runtime
(`process.execPath`; in the desktop app that is the Electron binary, and
`ELECTRON_RUN_AS_NODE=1` turns the child into a plain Node — embedded Node
22.x, past the server's `engines >=20`). The server package is resolved as a
dependency of this plugin, so the offline payload's pinned tgz is the exact
version that runs — a field machine with only apt's nodejs and no npm works
out of the box.

The server's stderr is inherited, so in the desktop app its log lines
("permission: starting in read_only mode", credential scope reports) mix
into the host's log — deliberately: one place to look during diagnosis.

## Connection supervision

One live connection, supervised. If the spawn fails at activation, a small
background retry series (5s/15s/45s) heals transient startup failures; after
that, revival is lazy — every `api/aishell/permission` and
`api/aishell/credentials/reset` request first revives a dead connection (a
failed revive cools down 10s, so a UI poll cannot become a spawn loop) before
reporting unavailable. A server process that dies mid-session is noticed
through the transport's closed notification and the same revive path applies.
Every successful (re)connection re-syncs the tool list and re-reads the
permission mode, so a revived server restores the full surface. Connection
failures are logged with the full launch command, so the next diagnosis
starts from the actual spawn line.

## Why the plugin owns its own MCP connection

It does not mount `@deepseek-ai/dsh-mcp-client`. That connector builds its `Client` with `capabilities: {}` and calls `callTool` without `allowInputRequired`, so on a 2026-07-28 connection the server's `auth` tool has no way to ask for credentials and falls back to reading `HW_ACCESS_KEY` from the environment. A stdio child's environment is fixed at spawn, so a credential change could only take effect by killing and re-spawning the server — dropping the connection and briefly unregistering every tool.

Instead this plugin runs its own client (`src/client.ts`): it declares the `elicitation` capability, keeps `autoFulfill` off, and fulfils each `elicitation/create` request from the credential store, so a rotated credential applies to the very next call with no restart anywhere. Secrets never enter the child's environment and never reach the model.

Tool discovery and registration still go through the MCP SDK's own sync path, reproducing `dsh-mcp-client`'s naming (`src/tools.ts`) — names, schemas, and result projection are identical to what the official connector would produce for the same server.

## The credential form

When the server asks for credentials and the store has none, there is nothing to answer with. Rather than returning the bare `input_required` — which the tool layer accepts as a success-shaped result and projects to empty text, making the model retry `auth` forever — the plugin emits `aishell/credential-request`. The credentials package's browser half renders a masked form in the composer; on submit the value goes through the ordinary credential route (IAM verification → keyring), the change is announced, and the waiting tool call resumes. A person who cancels fails the call with a readable message instead.

## Read-only mode

The read-only / read-write switch lives in the MCP server process, not here. The server exposes it as custom MCP request methods (`permission/get_mode`, `permission/set_mode`) rather than tools, so the model can neither see nor set it. The plugin relays it over `api/aishell/permission` for the browser chips, and feeds the current mode into a system-prompt context while read-only, so the model works as a reviewer rather than stopping early. The gate itself is enforced in the server: it refuses `terraform_apply` / `terraform_destroy` and every non-`GET`/`HEAD` API call the read-only registry does not recognise as a query.

## Config

| Field | Type | Default | Description |
|---|---|---|---|
| `command` | `string?` | `process.execPath` | Command that launches the MCP server. The default runs the packaged server entry under the host's own Node runtime. Set together with `args` when overriding (e.g. `command: 'npx'`, `args: ['-y', '@huaweidevtools/mcp-huaweicloud-ops-deploy@0.0.6']`). |
| `args` | `string[]?` | `[<packaged server entry>]` | Args for the launch command. Only meaningful together with an overridden `command`; setting `command` without `args` is rejected at activation. |
| `keyringService` | `string?` | `aishell-dsh` | Credential store service name (shared with aishell-llm/credentials). |
| `defaultRegion` | `string?` | `cn-north-4` | Region passed to the server as `HW_REGION_NAME`. |
| `credentialScope` | `string?` | `aishell-dsh` | Credential scope this plugin claims on the server, so DSH's stored credentials stay separate from every other client of the same server on this machine. 1-64 chars of `[a-z0-9_-]`, starting with a letter or digit. |
| `toolCallTimeoutMs` | `number?` | `60000` | Per-call timeout for MCP tools. |

The row in `cordis.patch.yml` deliberately carries no `config`: overriding `args` there would silently pin the install to whatever the profile spelled, which is how a `latest` build without the 2026-07-28 capability fix once got launched while the plugin code was correct.

## Why the server comes as an exact-version dependency

`dependencies` pins `@huaweidevtools/mcp-huaweicloud-ops-deploy@0.0.6` — the release line, exact, and the single source of truth for which build runs (the code holds no second copy of the version; see `src/server-launch.ts`). A moving dist-tag (whether `beta` or main's earlier `latest` pin) resolves against the registry at install time, which is precisely the network dependency the offline payload exists to eliminate (a first cold start had to download tens of MB, timing out on restricted networks).

Move the pin when a release the plugin actually needs ships, keeping it in step with the offline payload's tgz. Two things make a bump safe to judge, and both are checkable rather than a matter of trust: compare the two versions' `dependencies` on the registry (an added runtime dependency changes what the payload must ship), and launch the new build over stdio to confirm it answers `initialize` and lists its tools. `0.0.5 -> 0.0.6` passes both: the dependency set is identical across the two, and the server starts under the host's Node and lists 18 tools.

What 0.0.6 adds is `annotations` (MCP SEP-1416 risk hints) on all 18 tools, plus English `title` values that replace the earlier Chinese ones. **DSH does not read either field** — its MCP client maps tools with `name`, `rawName`, `description`, and `inputSchema` only — so this release changes nothing about how the tools behave under DSH. Other MCP clients (Claude Code, Cursor) do read them, which is where the value lands. Risk-gating inside DSH is a separate matter entirely, and annotations would not provide it even if they were forwarded: they are advisory hints, and the server's own gates remain the boundary.

## Storing credentials

**Web UI (recommended):** Install `aishell-credentials` (or the `aishell-base` bundle) — the Settings page gets an "AI Shell" section with AK/SK/SecurityToken input fields, verified against IAM before they reach the store.

**CLI fallback:**

```sh
node --input-type=module -e "
import { createCredentialsStore } from '@huaweidevtools/aishell-dsh-credentials-store';
const s = createCredentialsStore();
s.set('HW_ACCESS_KEY', 'your-ak');
s.set('HW_SECRET_KEY', 'your-sk');
// Optional: temporary security token (STS)
s.set('HW_SECURITY_TOKEN', 'your-token');
"
```

Credentials are read per elicitation, not snapshotted at startup, so a change takes effect on the next tool call. There is nothing to reload.

## What it does NOT touch

- `ctx.credentials` — DSH's own credential provider stays `dsh-credentials-local`.
- Other plugins' tools — only this server's tools are added to `ctx.tools`.
- The `aishell-credentials` settings schema — region comes from `Config.defaultRegion`; only non-secret status (`credentialsStored`, `accessKeyIdHint`, `lastError`, the pending-request session) travels through the settings document.

## Install

```sh
# Standalone (MCP tools only — bring your own credential store):
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-ops-deploy

# Or via the aishell-base bundle (full stack — credentials UI included):
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base
```

## License

Apache License 2.0.
