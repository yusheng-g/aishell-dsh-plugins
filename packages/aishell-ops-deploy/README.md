# @huaweidevtools/aishell-dsh-ops-deploy

Mounts the [huaweicloud-ops-deploy](https://github.com/huawei-developers/mcp-huaweicloud-ops-deploy) MCP server onto DSH, giving every agent that carries this plugin Huawei Cloud infrastructure tools out of the box — Terraform deployment workflows, OpenAPI calls, resource inventory, and cost estimates.

## How it works

```
aishell-ops-deploy apply()
  → launches: npx -y @huaweidevtools/mcp-huaweicloud-ops-deploy@latest
    (env carries HW_REGION_NAME and the credential scope — never a secret)
  → MCP handshake → tools/list (18 tools)
  → tools registered on ctx.tools as mcp__huaweicloud-ops-deploy__<tool>
  → agent calls terraform_plan / openapi_request / list_existing_resources / ...

per tool call, the plugin's client proxy:
  → callTool with allowInputRequired (autoFulfill off)
  → the server asks for credentials via elicitation
  → the proxy answers from the credential store — no form, no environment
  → retries with inputResponses; the caller sees one ordinary tool result
```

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
| `command` | `string?` | `npx` | Command that launches the MCP server. |
| `args` | `string[]?` | `['-y', '@huaweidevtools/mcp-huaweicloud-ops-deploy@latest']` | Args for the launch command. Overriding this pins the install to a fixed build. |
| `keyringService` | `string?` | `aishell-dsh` | Credential store service name (shared with aishell-llm/credentials). |
| `defaultRegion` | `string?` | `cn-north-4` | Region passed to the server as `HW_REGION_NAME`. |
| `credentialScope` | `string?` | `aishell-dsh` | Credential scope this plugin claims on the server, so DSH's stored credentials stay separate from every other client of the same server on this machine. 1-64 chars of `[a-z0-9_-]`, starting with a letter or digit. |
| `toolCallTimeoutMs` | `number?` | `60000` | Per-call timeout for MCP tools. |

The row in `cordis.patch.yml` deliberately carries no `config`: overriding `args` there would silently pin the install to whatever the profile spelled, which is how a `latest` build without the 2026-07-28 capability fix once got launched while the plugin code was correct.

## Why the server comes from the `latest` dist-tag

The credential-elicitation path this plugin depends on first shipped on the `beta` line (0.0.1-beta.4) while `latest` still resolved to a build that probed client capabilities through the deprecated `Server.getClientCapabilities()` and answered `server not initialized` on this era. That build is gone from `latest`, which now resolves to the released `0.0.1` line, so the plugin no longer pins `beta`. Tracking `latest` is what lets it pick up the server's fixes without a release of its own.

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
