# @huaweidevtools/aishell-dsh-deploy

Huawei Cloud infrastructure tools for DSH. The agent can design a deployment,
price it, write the Terraform, and run it — with a read-only switch and a
credential model that neither the model nor a tool call can bypass.

## What you get

17 tools, registered as `aishell__<name>`:

| Group | Tools | What they do |
|---|---|---|
| Deployment workspace | `create_deployment`, `delete_deployment` | Create or remove a workspace directory; deletion is refused while cloud resources are recorded |
| Design | `update_networking`, `update_cost` | Write the networking contract and the cost estimate, validating cross-file references |
| Huawei Cloud | `apiexplorer`, `openapi_request`, `list_existing_resources`, `terraform_examples_export` | Look up API definitions, call any signed API, inventory what already exists, export `.tf` examples |
| Terraform | `provider_schema`, `terraform_install`, `terraform_init`, `terraform_plan`, `terraform_apply`, `terraform_destroy`, `terraform_refresh`, `terraform_state`, `terraform_import` | The full lifecycle, with credential scanning, cost and networking gates before anything runs |

`auth` is not here. It lives in `aishell-credentials`, which owns the AK/SK form
and the store, and registers `aishell__auth` to verify the stored pair and
report the account and its projects.

The prefix exists because this plugin is not the only source of cloud tools in a
deployment. A bare `terraform_apply` in a shared namespace is one collision away
from calling someone else's tool.

## How it fits together

```
apply()
  → opens one credentials store (the aishell-dsh-plugins keyring this whole set shares)
  → registers the 17 tools on ctx.tools
  → registers one Host route for the permission switch
```

A tool call runs in this process. There is no child process, no transport, and
no second credential store — so a credential rotated in the form applies to the
very next call, and a cleared one stops working immediately.

## Credentials

Nothing is collected through a tool call. `aishell-credentials` owns the AK/SK,
the form that collects them, and the store; this plugin only reads, through
`credentials-store/accounts` — the same account names and pairing rule
`aishell-llm` and `aishell-e2b` use.

Mounted without that package, the tools still register, and every call fails
with "not authenticated" until credentials exist in the store. There is nothing
to reload and nothing to restart.

## Read-only mode

The switch is process state, read and written directly by
`api/aishell/permission`. A switch takes effect before the next tool call
starts, not after the one already running.

It is enforced in two places, because the tools reach the cloud two ways:

- **The signed-HTTP funnel.** Every API call goes through one client, so
  `openapi_request`'s arbitrary method and URL are covered without each tool
  having to remember to ask. `GET` and `HEAD` are queries; anything else is
  looked up in a table of known read operations, and an unknown one is denied.
- **The tool registry.** `terraform_apply` and `terraform_destroy` never touch
  the HTTP client, so they are refused by name.

The mode is out-of-band: it appears in no tool description, no tool result, and
nothing in the model's context can change it. While read-only, the model gets a
prompt context explaining the posture, so it works as a reviewer — producing the
plan and the exact commands — rather than stopping early.

## Config

| Field | Type | Default | Description |
|---|---|---|---|
| `defaultRegion` | `string?` | `cn-north-4` | Region every signed request and terraform run uses. |
| `toolCallTimeoutMs` | `number?` | `60000` | Per-call budget. A real `terraform_apply` runs for minutes. |

The region is not verified — see below.

### Why the region is not verified

IAM is a global service. The region in a verification URL only routes to a
regional replica; it does not scope the result. A wrong region still answers 200
with the same account, and the mismatch surfaces at the first region-scoped
call. Conflating the two would report "invalid credentials" for a typo'd region
setting and send the reader to check the wrong thing.

## The data files

Two artifacts ship beside the bundle and are read at call time:

| File | Source | In the repository? |
|---|---|---|
| `permission-registry.json` | Committed | yes |
| `terraform-examples.zip` | `pnpm run fetch-examples` | no |

- `permission-registry.json` — the table that decides whether an arbitrary URL
  is a query. Without it, read-only mode refuses every non-`GET`, which is the
  safe direction.
- `terraform-examples.zip` — the `examples/` tree of the official
  `terraform-provider-huaweicloud` repository, which
  `aishell__terraform_examples_export` unpacks for the model to read.

Both land in `lib/data/` at build time, which is where `src/data-paths.ts` looks.
They are deliberately not resolved from the working directory — a workspace file
must not be able to choose what this plugin considers read-only.

### Fetching the examples

The archive is derived from a public repository, so it is fetched rather than
committed: a committed copy looks current forever, and 1650 files nobody edits
would be rewritten by every refresh.

```sh
pnpm run fetch-examples
```

That clones only the provider's `examples/` directory — a blobless sparse
checkout — and packs it. It tries the GitCode mirror first and GitHub second;
the mirror exists because the primary host is often unreachable from mainland
networks.

Run it once after cloning, and again whenever the provider's examples should be
refreshed. `build:bundle` refuses to run without the archive and names this
command, so a missing file cannot produce a package that builds clean and fails
on its first call.

## Layout

```
src/
  index.ts               entry: tools, permission route, credential source
  bridge.ts              tool declaration → DSH tool definition
  types.ts               the tool ↔ harness contract
  credentials.ts         store read + account identity
  permission.ts          the wire vocabulary the browser sends
  permission/
    mode.ts              the switch
    gate.ts              enforcement
    registry.ts          the query table
  permission-route.ts    the Host route the chip calls
  permission-context.ts  the read-only prompt context
  tools/                 the 17 tools
  gates/                 pre-run safety gates (cost, credential, networking, env)
  schemas/               networking and cost schemas
  auth-*.ts              request signing and the signed HTTP client
  utils/                 zip extraction, hashing
  data/                  shipped artifacts
  data-paths.ts          where those artifacts live at runtime
  version.ts             the version a deployment snapshot records
```

## Install

```sh
# Standalone: reads the store but has no form to write it,
# so mount aishell-credentials alongside.
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-deploy

# Or the full set:
dsh plugin --profile <name> add @huaweidevtools/aishell-dsh-base
```

## License

Apache License 2.0.