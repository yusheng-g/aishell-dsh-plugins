# @huaweidevtools/aishell-dsh-llm

OpenAI-compatible LLM adapter for DSH. Registers the `aishell` provider route on `ctx.llm`, routing model calls through the aishell gateway with direct AK/SK signing.

Besides the live route, the plugin declares `aishell` in the configurable-provider directory (`ctx.llm.registerConfigurableProviders`) — the directory the Models page joins with live routes, so the route shows up as a configurable provider row with its own settings address. The plugin also carries a Config schema; the settings mirror only lists namespaces whose plugin declares one, so without it the Models page would not show the row.

## How it works

```
User selects aishell/<model>
  → GatewayAdapter.stream(options)

  Every request is signed directly with AK/SK (SDK-HMAC-SHA256):
    → credential store reads HW_ACCESS_KEY + HW_SECRET_KEY (+ optional HW_SECURITY_TOKEN)
    → sign(POST, host, /chat/completions, query, body) → signed headers
    → POST {baseUrl}/chat/completions  (signed headers, OpenAI wire format)
    → parseSse → translate → StreamChunks

  Model listing:
    → GET {baseUrl}/models  (AK/SK signed)
    → returns OpenAI-compatible model list
```

No intermediate API-key exchange or config fetch — every request is signed with the user's AK/SK. The credential store (OS keyring with fingerprint + memory fallback) holds the AK/SK; this adapter only reads them.

## What it does NOT touch

- `ctx.credentials` — DSH's own credential provider stays `dsh-credentials-local`. User-configured models and `.credentials.yaml` keep working.
- `llm-deepseek` / other adapters — user's existing providers are unchanged.
- No tools, commands, or session behavior is modified.

## Install

```sh
# Standalone (LLM adapter only — no credentials UI):
dsh plugin --profile <name> add link:<repo>/packages/aishell-llm

# Or via the aishell-base bundle (full stack):
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base
```

## Config

| Field | Type | Default | Description |
|---|---|---|---|
| `baseUrl` | `string?` | `https://api.aishell.openbuildlab.com` | Chat API base URL. `/chat/completions` and `/models` are appended. |
| `keyringService` | `string?` | `aishell-dsh` | Credential store service name. |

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

## License

Apache License 2.0.
