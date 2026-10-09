# @huaweidevtools/aishell-dsh-ops-deploy

Mounts the [huaweicloud-ops-deploy](https://github.com/huawei-developers/mcp-huaweicloud-ops-deploy) MCP server onto DSH, giving every agent that carries this plugin Huawei Cloud infrastructure tools out of the box — Terraform deployment workflows, OpenAPI calls, resource inventory, and cost estimates.

## How it works

```
aishell-ops-deploy apply()
  → createCredentialsStore().get(HW_ACCESS_KEY / HW_SECRET_KEY / HW_SECURITY_TOKEN)
  → assemble env = { HW_REGION_NAME, HW_ACCESS_KEY, HW_SECRET_KEY, HW_SECURITY_TOKEN }
    (values are resolved strings — no !!js, no process.env)
  → ctx.loader.create({ name: '@deepseek-ai/dsh-mcp-client', config: { env, ... } })
    → dsh-mcp-client spawns: npx -y @huaweidevtools/mcp-huaweicloud-ops-deploy
    → stdio handshake → tools/list (18 tools)
    → tools registered on ctx.tools (global, all agents)
    → agent calls terraform_apply / openapi_request / list_existing_resources / ...
```

DSH's official `@deepseek-ai/dsh-mcp-client` owns the connection, reconnection, and tool registration — this plugin does no bridging of its own. The MCP server signs requests internally with the AK/SK, so credentials never reach the LLM.

## Why credentials are read in apply(), not via `!!js`

The aishell credential store keeps AK/SK in the OS keyring, not in environment variables. A static `cordis.patch.yml` row would express env as `!!js process.env.XXX`, which the Loader evaluates once at activation — a snapshot taken before the keyring is read, racing on plugin activation order. Instead this plugin reads the keyring directly in `apply()` and passes the resolved strings into `ctx.loader.create()`. There is no expression to evaluate and no ordering dependency.

## What it does NOT touch

- `ctx.credentials` — DSH's own credential provider stays `dsh-credentials-local`.
- Other plugins' tools — dsh-mcp-client only adds the MCP server's tools to `ctx.tools`.
- The `aishell-credentials` settings schema — region comes from `Config.defaultRegion` (see below); a future enhancement may add region to the settings namespace.

## Install

```sh
# Standalone (MCP tools only — bring your own credential store):
dsh plugin --profile <name> add link:<repo>/packages/aishell-ops-deploy

# Or via the aishell-base bundle (full stack — credentials UI included):
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base
```

`@deepseek-ai/dsh-mcp-client` is pulled in as a shared runtime dependency by the `aishell-base` bundle. For a standalone install, add it to the profile root or a parent bundle so the Loader can resolve the programmatic entry.

## Config

| Field | Type | Default | Description |
|---|---|---|---|
| `command` | `string?` | `npx` | Command that launches the MCP server. |
| `args` | `string[]?` | `['-y', '@huaweidevtools/mcp-huaweicloud-ops-deploy']` | Args for the launch command. |
| `keyringService` | `string?` | `aishell-dsh` | Credential store service name (shared with aishell-llm/credentials). |
| `defaultRegion` | `string?` | `cn-north-4` | Region used when no credential value supplies one. |

## Storing credentials

**Web UI (recommended):** Install `aishell-credentials` (or the `aishell-base` bundle) — the Settings page gets an "AI Shell" section with AK/SK/SecurityToken input fields. Values are transferred to the credential store.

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

## Credential snapshot & reload

The env passed to the MCP subprocess is a snapshot taken when `apply()` runs. AK/SK are read as a pair — if either is missing from the credential store (or the store backend is unreachable), neither is injected and a warning is logged naming the service, so the failure isn't silent. Startup is not blocked (`failOnStartupError` stays off); the MCP server's `auth` tool can still elicit credentials at call time. Store both AK and SK, then reload this plugin for the new credentials to take effect — edit its `cordis.patch.yml` row to trigger DSH's live HMR, or restart the agent. The MCP server re-spawns with the fresh env.

## First-run npx download

On first use `npx` downloads the MCP server package, which can take a few seconds. `failOnStartupError` is off, so a slow download or a missing `npx` will not block agent startup — the `auth` tool can elicit credentials at call time instead. To skip the download on every start, pre-install the package and point `command`/`args` at the local entry (e.g. `node` + `node_modules/.../dist/index.js`).

## License

Apache License 2.0.
