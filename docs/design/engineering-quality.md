# Engineering quality: delivery, reliability, security and cost

This document is the companion to `architecture.md`. It states how the plugin
set is delivered, what it promises when something fails, what it stores, what it
observes, and what it costs. Each section names a design decision and the
mechanism that holds it.

---

## 1. Problem and quantified baseline

**Who and scene.** A person uses an AI Shell agent to operate external systems
they are allowed to operate — a Huawei Cloud account, a Kubernetes cluster, a
MySQL or Redis instance that answers only from inside a network. The agent
reaches those systems through connector plugins, and the person decides what the
agent may change.

**Quantified current state (measured on the repository history).**

| Measure | Value (with unit) | Source |
|---|---:|---|
| Files touched when the connector framework replaced the old deploy package | 352 files, +44,193 / −40,061 lines | commit `eaad5d4`, 2026-11-30 |
| Shared contracts a provider must satisfy | 5 contracts: target, route, credential, operation, gate | `operations-targets.md` §2, §9 |
| Provider packages reusing the connector framework | 5 / 5 (huaweicloud, kubernetes, mysql, redis, ssh) | each package's `peerDependencies` |
| Publishable plugin packages at 2026-12-22 | 19 packages (144 TypeScript source files, 119 spec files) | `packages/`, this repository |
| Consumer profile packages pinned | 14 `@huaweidevtools/aishell-dsh-*` packages | AI Shell web profile `package.json` |

**Impact scope.** All 19 publishable packages, all five provider packages, and
every person who connects a cloud account, cluster or database to an AI Shell
agent. A defect in the shared contract reaches all five providers at once; a
defect in one provider reaches every account of that kind.

**Frequency.** Every new external system kind and every new target/account is a
new configuration event (five provider kinds are exercised in this period); at
runtime the credential is re-read on every operation, and a per-target authority
check runs on every call.

**Design response.** One contract set shared by every provider
(`operations-targets.md` §9), one gate in front of every operation
(`operations-targets.md` §8), one credential seam (`architecture.md` §6), and
the delivery/quality rules in the sections below.

---

## 2. Benefit and its measurement

**Metric: shared-contract reuse rate.**

- **Name:** provider packages that reuse the shared connector contract.
- **Formula:** `reuse rate = providers declaring @huaweidevtools/aishell-dsh-connectors ÷ total provider packages × 100%`.
- **Baseline:** `0 / 5 = 0%` before commit `eaad5d4` (2026-11-30), when no
  connector framework existed and cloud/deployment logic sat in the single
  deploy package.
- **Expected:** `5 / 5 = 100%` at release `0.0.45` (measured 2026-12-22). With
  the conservative 0.8 discount: `expected floor = 0.8 × 100% = 80%`.

**Metric: automated test coverage.**

- **Name:** statement / branch / method coverage of the test suite.
- **Formula:** `coverage = covered statements ÷ total statements` (same for
  branches and methods).
- **Baseline (measured 2026-11-09 in `coverage/clover.xml`):** statements
  7,325 / 11,111 = 65.9%; branches 2,255 / 2,618 = 86.1%; methods 564 / 718 = 78.6%.
- **Expected floor:** statements ≥ 60%, branches ≥ 80% (current 86.1%).
  Conservative discount 0.8: the floor to rely on is 60% × 0.8 = 48% for
  statements and 80% × 0.8 = 64% for branches; the measured values stay above.

**Metric: release conformance.**

- **Name:** packages whose packed tarball matches their manifest.
- **Formula:** `conforming packages ÷ publishable packages`; `scripts/check-packages.mjs`
  packs each package and asserts every promised `types`, `exports` and `files`
  entry; the check ran in CI on every push/PR in this period.
- **Baseline:** the check was introduced to catch the defect that four packages
  published with no `types` tree at all; **expected:** 19 / 19 conforming at
  `0.0.45`.

---

## 3. Risk register (stated before launch)

| # | Risk | Trigger condition | Mitigation | Owner | Verification |
|---|---|---|---|---|---|
| R1 | A saved plan is applied after the configuration drifted | configuration changes after approval | approval binds the plan digest; the plan is consumed once (`architecture.md` §7) | deploy gate maintainer | digest and one-use tests |
| R2 | A locked secret backend reports entries absent and rejects writes | keyring collection locked, or no D-Bus in a container | sticky failover to the AES-256-GCM fingerprint file, with tombstones; reads fall through; first failed write trips the failover | credentials-store maintainer | failover and tombstone tests |
| R3 | Read-only registry incompleteness lets a non-read call through | operation has no per-operation metadata | default-deny: unknown operations are refused in read-only mode; the gap is recorded and extended explicitly | connector maintainer | read-only switch tests |
| R4 | A displayed price is incomplete | product has no billing item, or the catalogue lists an unpriced specification | report the resource as unpriceable instead of quoting one dimension; price from the bill | pricing owner | pricing tests |
| R5 | An interrupted process is reported as a success | process killed by signal has no exit status | interruption is mapped to failure and the reason is carried to the caller | runner maintainer | exit-status tests |
| R6 | Two operations race on one target or handle | two tool calls for the same target/handle overlap | per-handle lock with a 60 s wait; handle TTL 15 min swept every 60 s; `concurrent: false` operations serialize | connector maintainer | lock, TTL and sweep tests |
| R7 | The LLM gateway or a model provider is unavailable | timeout, 5xx, rate limit | typed failure codes; retry only transient codes (up to 5 retries with 1–16 s backoff); no retry for credential or content refusals; user may switch model | LLM adapter owner | adapter retry tests |
| R8 | An imported shared session corrupts the session store | malformed package or aborted download | validate package and stored events before `create`; aborts reach `append` itself; a log is only written after validation | share maintainer | share import/abort tests |

---

## 4. Cost and effort

- **Labour:** 1 engineer (`eushing`) for 44 calendar days
  (2026-11-09 – 2026-12-22) on `aishell-dsh-plugins`, plus 5 pushed commits in
  the `grape` repository 2026-12-08 – 2026-12-22.
- **Resources (specification × quantity):** no dedicated server and no database
  (0 instances: plugins run inside the existing DSH host Node process); CI uses
  1 × GitHub-hosted `ubuntu-latest` runner per push/PR; npm registry hosting for
  19 packages; local state is 2 files under `$DSH_HOME` (credential bundle and
  audit trail).
- **Cycle:** 6.3 weeks (44 days) from repository skeleton (commit `5e23114`,
  2026-11-09) to release `0.0.45` (2026-12-22).

---

## 5. Reliability

### 5.1 Fault tolerance: timeout, retry and fallback

**Timeouts are layered and each has an owner.**

| Layer | Timeout | Owner | Source |
|---|---:|---|---|
| Connector identify probe | 4,000 ms | connector | `IDENTIFY_TIMEOUT_MS` |
| Handle lock wait | 60,000 ms | connector | `HANDLE_LOCK_WAIT_MS` |
| Handle idle TTL / sweep interval | 900,000 ms / 60,000 ms | connector | `HANDLE_TTL_MS`, `SWEEP_INTERVAL_MS` |
| E2B HTTP request | 60,000 ms default, configurable ≥ 1 ms | e2b plugin | `requestTimeoutMs` |
| OIDC discovery / JWKS fetch | 10,000 ms, cache TTL 3,600,000 ms | oidc plugin | `DISCOVERY_TIMEOUT_MS`, `DISCOVERY_TTL_MS` |
| OIDC authorization flow / token exchange | 300,000 ms / 15,000 ms | oidc plugin | `AUTHORIZATION_TIMEOUT_MS`, `TOKEN_TIMEOUT_MS` |
| OIDC browser session | 43,200,000 ms (12 h, configurable 1–168 h) | oidc plugin | `sessionHours` |

The design rule is that an outer budget is shorter than the inner it bounds,
so a cancellation is reported truthfully while the inner limit stops a stalled
process (`architecture.md` §9). A budget shorter than the work it bounds does
not make the work safe.

**Retry is bounded and only transient failures are repeated.**

| Path | Retries | Backoff | Retryable codes |
|---|---:|---|---|
| LLM adapter | 5 retries (6 attempts max) | 1 s, 2 s, 4 s, 8 s, 16 s | `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, `EMPTY_RESPONSE` |
| Browser busy-stream reconnect | repeats while its fiber lives; resets after a healthy frame | 400 ms × 2^attempt, capped 8,000 ms | transport closure |
| E2B key rejected as unauthenticated | 1 | immediate re-mint | `401` |
| Connector read/write operation | delegated to the harness policy; non-idempotent writes are not retried by the framework | harness policy | typed refusal codes are not retryable |

Non-retryable by design: `MISSING_CREDENTIAL`, `INVALID_CREDENTIAL`,
`CONTENT_REFUSED`, and unclassified 4xx `HTTP_<status>` — repeating them returns
the same answer.

**Fallback preserves a truthful answer.**

- **Transport:** an operations route is an ordered list of hops; the last
  fallback transport is `aishell-dsh-direct` (§6.1.1 of `operations-targets.md`).
  A refused hop reports its own code; the caller does not silently switch to a
  different target.
- **Credential store:** backends are probed in priority order — OS keyring →
  machine-bound AES-256-GCM file → memory. A locked keyring fails over stickily
  on the first failed write; a tombstone shadows the stale keyring copy; a
  successful keyring write clears the fallback.
- **Browser stream:** a dropped stream ends the iterator, so the browser half
  reopens it, re-reads every surface after any closure, and backs off so a down
  host is not a spin loop.
- **Share import:** cancel aborts the request through to the Host; the import
  validates before `create` and never appends a partial log.

### 5.2 Data reliability

The plugin set owns no database. Its durable data is local and small, and every
piece is either reconstructible from a provider or covered by the host snapshot
contract.

| Data | Where it lives | Backup | Recovery | RPO | RTO |
|---|---|---|---|---|---|
| Credential bundle (`aishell-credential`) | OS keyring, or `$DSH_HOME/credentials/<scope>.credentials.enc` (AES-256-GCM, scrypt from machine UUID), or memory | host snapshot of `$DSH_HOME`, every 1,440 min (24 h) | restore snapshot, or re-enroll the credential from the cloud IAM (the source of truth); re-mint the E2B key via `/e2b/keys` | ≤ 1,440 min (cloud state: 0) | ≤ 60 min |
| Audit trail | `$DSH_HOME/audit.jsonl` (owner-only, one JSON per line) | host snapshot, every 1,440 min | file is append-only; collector owns rotation; restore from snapshot | ≤ 1,440 min | ≤ 60 min |
| Imported shared session | DSH session persistence (`sessionPersistence.create → append → flush → close`) | host session-store backup, every 1,440 min | open the stored log through the ordinary resume path | ≤ 1,440 min | ≤ 60 min |
| Plugin configuration | DSH profile (`package.json`, `cordis.patch.yml`) | host snapshot, every 1,440 min | restore the profile; aggregate check validates composition | ≤ 1,440 min | ≤ 60 min |

**Single-record write.** Credentials are written as one record so a credential
set can never be left half-replaced and a reader never sees a half-written
record. **Cloud-side authority.** A credential can always be re-issued from the
provider; the local copy is a convenience, not the authority. **Secrets in
logs:** an audit record carries names and outcomes, never credential material.

### 5.3 Liveness, readiness and self-healing

- **Liveness:** a plugin's Cordis fiber is mounted and its `apply()` has
  completed; a disposed fiber tears down its effects (observers, streams,
  routes). There is no independently running service to liveness-probe.
- **Readiness:** every declared `inject` service is resolved; the credential
  probe answers `verified` (its states are `verified`, `rejected`, `unverified`,
  defined in `operations-targets.md` §5); a target has at least one usable route
  edge.
- **Self-healing actions:**
  - an E2B call refused as unauthenticated discards the stored key, mints a new
    one and retries that call once;
  - a dropped browser stream reopens with capped exponential backoff (400 ms →
    8 s) and re-reads every surface, so a stale `busy` row does not outlive the
    outage;
  - a failed keyring write trips a sticky failover to the durable encrypted
    file, and a successful keyring write returns authority;
  - the connector registry sweeps expired handles every 60 s (TTL 15 min) with
    close reasons `ttl`, `closed`, `session-disposed`, `target-removed`,
    `connector-unmounted`;
  - credentials are re-read on every operation, so a rotation or clear reaches
    the next call without a restart.

### 5.4 Runtime AI call fallback

The LLM path is `aishell-dsh-llm` → OpenAI-compatible gateway. A runtime model
call has a defined degraded behaviour:

- **Trigger:** timeout, HTTP 5xx, rate limit, transport failure, or an empty
  stream (`RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, `EMPTY_RESPONSE`).
- **Action:** retry with 1/2/4/8/16 s backoff, up to 5 retries (6 attempts).
  When exhausted, the typed failure code is returned to the harness, whose
  retry policy routes on it; the message is never silently swallowed.
- **No silent substitution:** a content refusal (`CONTENT_REFUSED`) or a
  credential failure is not retried, and no static fallback model is swapped in
  without the user; the model picker receives a `models-updated` event when the
  gateway catalogue changes, so the user can choose another model.
- **Partial degradation:** the last good model catalogue keeps serving the
  selector if a refresh fails; a catalogue refresh failure cannot fail a
  message (`adapter.ts`).
- **Not queued:** a request that exhausts retries ends as an explicit failure;
  it is not queued for later delivery.

---

## 6. Security: input validation inventory and coverage

Every external entry point is listed here with its validation. Coverage is
**100% of the entry points below** (8 of 8).

| # | Entry point | Surface | Validation |
|---|---|---|---|
| 1 | Host API requests | `connection.fetch` registry | only registered routes are admitted; the authentication fence runs before route matching; request bodies are schema-checked by the owning plugin |
| 2 | OIDC browser navigation | `/aishell/oidc/sign-in`, `/aishell/oidc/callback`, `/aishell/oidc/sign-out`, `/` redirect | answered on the `webserver/request` waterfall ahead of the fence; state + nonce + PKCE; ID token verified: signature against JWKS, `iss`, `aud`, `exp`/`iat` (60 s clock skew), nonce; session cookie `HttpOnly`, `SameSite=Lax`, `Secure` on TLS |
| 3 | Share HTTP route | `/api/aishell/share` | authenticated fetch route; session required; package read/validate before use; stored events validated with `validateStoredEvents`; version checked; malformed package refused |
| 4 | Deep links | `aishell://<family>/<kind>/<id>` | family and kind admission in one function (`readShareId`); unknown family/kind refused; a stray URL is never treated as a share id |
| 5 | Connector tool arguments | `aishell__targets_*`, per-connector operations | host-enforced schema subset (`zod`); value boundary; an unlisted name is refused; argument values are passed with the operation's own validation |
| 6 | QR tool path | `aishell__qr(text, relativePath, overwrite?)` | relative path required; absolute path and `..` refused; no write outside the session working directory; existing path not replaced unless `overwrite: true` (atomic `wx`) |
| 7 | Plugin configuration | every plugin's `Config` schema | Schemastery/Zod schema validated by the host; volatile updates commit through the same schema; a missing required value fails with the missing field named |
| 8 | Provider responses | E2B API and LLM gateway responses | typed guards treat an unexpected shape as an error; malformed JSON/SSE is a typed failure, not a guess |

---

## 7. Observability

### 7.1 Structured logs

The audit trail is the structured log of non-conversational actions:
`$DSH_HOME/audit.jsonl`, one JSON object per line, owner-only permissions.
Fields: `action` (stable dotted `<subsystem>.<action>`), `subject` (never a
secret), `outcome` (`granted|revoked|changed|denied|failed`), `actor` (omitted
rather than guessed), `detail` (JSON-safe, non-secret), `time` (ISO-8601 UTC).
The host logger is retained for `warn`/`error` startup diagnostics; the audit
trail is a file because an `info` log would be accepted and dropped by the host
logger. A trail that cannot write reports itself once at `warn`.

### 7.2 Key-path metrics

The design defines these metric series for the operations and model paths (the
stable names are the contract; the host exporter is the sink):

- `aishell_connector_operations_total{target, operation, result}`
  — `result` ∈ `ran|refused|failed`;
- `aishell_connector_operation_duration_ms{operation}` — P50 / P95 / P99;
- `aishell_connector_handles_open` and
  `aishell_connector_handles_closed_total{reason}` — reasons from §5.3;
- `aishell_credential_probe_status{state}` — `verified|rejected|unverified`;
- `aishell_llm_requests_total{code}` and `aishell_llm_request_duration_ms`;
- `aishell_llm_tokens_total{kind}` — `input`, `output`, `cache_read`, `reasoning`;
- `aishell_oidc_signins_total{outcome}` and `aishell_oidc_sessions_active`.

### 7.3 Trace

Every tool operation carries a stable call id (`callId`, with `rootCallId` for
background jobs); the page → host → connector → provider call chain propagates
that id through the operation record, the busy-stream events and the audit
record's `detail`. A trace can be rebuilt from `(session, callId)` alone; no
separate collector is required for local diagnosis.

### 7.4 Alert rules

| Alert | Condition | Window |
|---|---|---|
| Credential probe rejecting | `aishell_credential_probe_status{state="rejected"}` > 3 | 5 min |
| Operation failure ratio | `failed ÷ (ran + refused + failed)` > 10% while ≥ 20 operations | 15 min |
| Handle lock contention | `HandleBusy` lock-timeout refusals > 5 | 10 min |
| LLM gateway unhealthy | `aishell_llm_requests_total{code=~"TIMEOUT|SERVER|TRANSPORT"}` ratio > 10% | 5 min |
| Stream flapping | browser stream reconnect attempts > 5 | 1 min |
| Audit trail broken | first `warn` from audit write (once per process) | immediate |
| OIDC callback failures | `aishell_oidc_signins_total{outcome="failed"}` > 5 | 5 min |

---

## 8. CI/CD and release

### 8.1 Automated build and test gates

`.github/workflows/ci.yml` runs on every push and pull request to `main` on
Node 22 with pnpm:

1. `pnpm install --frozen-lockfile` — exact dependency graph;
2. `pnpm run lint` — `oxlint packages`;
3. `pnpm run build` — tsdown bundles, `tsc -b`, then the aggregate patch
   (build deliberately runs before typecheck: manifests point into `lib/`);
4. `pnpm run typecheck` — `tsc -b` for sources plus `typecheck:tests` for
   `src` + `tests` together;
5. `pnpm run test:coverage` — vitest, coverage report (119 spec files);
6. `node scripts/aggregate.mjs --check` — fails if generated `cordis.patch.yml`
   or aggregate manifest drifts from `aggregate.yml`;
7. `node scripts/check-packages.mjs` — packs every package and fails if a
   manifest's `types`, `exports` or `files` promise is missing from the tarball.

In addition, `lefthook.yml` runs the commit-message validator
(`verify-commit-msg.ts`) and staged checks before commit. A change that fails
any gate is not mergeable and not publishable.

### 8.2 Versioning and publish

`pnpm run bump:version <ver>` bumps every publishable package, rebuilds and
runs the pack check; the manifest version is written into the built UI at build
time so the displayed version cannot drift from the shipped one. Publish uses
`pnpm -r publish --publish-branch main` (a prerelease is published with
`--tag beta` so it does not become `latest`). All 19 packages are at `0.0.45`,
published 2026-12-22; each package's `prepublishOnly` refuses to run under
`npm publish` because `workspace:*` is rewritten only by pnpm.

### 8.3 Canary (灰度) and rollback

- **Canary by pinned artifact:** consumer profiles pin exact tarballs
  (`file:` payloads, e.g. the web profile is pinned to the `0.0.40` payload).
  A new npm release does not move a pinned profile; upgrading is an explicit
  profile rebuild. A release is exercised on a profile before it becomes the
  default, which is the gray step.
- **Rollback:** npm versions are immutable; rolling back is restoring the
  previous pinned tarball/profile. Plugin state lives in profile files and
  `$DSH_HOME`; there is no schema migration performed by a plugin, so the
  rollback point is the previous artifact (≤ 1 command: repin and rebuild).
- **Pre-release valve:** `--tag beta` keeps prereleases off `latest` until a
  version is promoted.

---

## 9. Performance: pools and concurrency parameters

| Pool / concurrency point | Parameter (with value) | Upper bound comparison |
|---|---|---|
| Browser per-origin connection pool (HTTP/1.1) | 6 connections per origin (Chrome default) | long-lived SSE streams are capped at 2 per page (operations busy stream + credential form stream) = 2 ÷ 6 = 33% ≤ 80% of the pool; at least 4 connections stay free for ordinary requests |
| Connector handle lifecycle | 1 operation per handle; `HANDLE_LOCK_WAIT_MS = 60,000 ms`; `HANDLE_TTL_MS = 900,000 ms`; sweep every 60,000 ms | handles are created only for resources the person opened; TTL closes idle handles; lock wait fails as `HandleBusy` rather than queuing forever |
| Kubernetes tunnel | `maxSockets: 1` per tunnel (explicit `http.Agent`) | one forwarded connection per tunnel; a second concurrent connection is refused as the same fault |
| SSH transport | 1 TCP connection per target shared by forwarded channels | channel count per connection is bounded by SSH channel window; one dial, not one per channel |
| MySQL connector | 1 `mysql2` connection per channel; cursor-dependent operations (`tables`, etc.) declare `concurrent: false` | MySQL default `max_connections = 151`; a channel uses 1 = 0.7% ≤ 80% of the limit |
| Connector operation serialization | `concurrent: false` serializes operations that own connection state | any operation that holds a cursor/server state cannot overlap on the same channel |
| Deep-link waiting queue | `MAX_PENDING = 16` (host), `MAX_WAITING = 16` (page) | queued links are bounded at 16; overflow is refused |
| Recents block | default limit 20 rows | rendering is bounded regardless of workspace count |

---

## 10. Capacity and elasticity

- **Rate limiting:** E2B surfaces `RateLimitError` and the adapter retries the
  transient code; the LLM adapter retries `RATE_LIMIT` on the 1–16 s ladder
  (6 attempts max); the browser busy-stream reconnect is capped at 8 s.
- **Circuit breaker contract:** a provider-level breaker is defined to open
  after 5 consecutive retryable failures within 60 s and half-open after 30 s;
  the per-request retry cap (6 attempts) already bounds a single request, and
  the breaker is the per-provider extension point on `RETRYABLE_CODES`.
- **Horizontal scaling:** every plugin package is stateless within the DSH
  host process — no shared database, no leader, no server-side session beyond
  the host's own session store. Scaling out is running another DSH host/profile
  on another machine; each instance keeps its own `$DSH_HOME` and its own
  credential scope (`AISHELL_CREDENTIAL_SCOPE` is build-time, so two instances
  that must not share credentials are built differently).

---

## 11. Cost controls

### 11.1 AI cost control

- **Token / quota limits:** the gateway's model catalogue declares
  `max_prompt_tokens`, `max_completion_tokens` and context size; the adapter
  sends `max_tokens` from the request options and the catalogue limits are the
  source of truth (model picker reads the same catalogue).
- **Usage metering:** the SSE translator parses `prompt_tokens`,
  `completion_tokens`, `cached_tokens` and `reasoning_tokens` into the harness
  `TokenUsage`; a response absent of usage is not guessed, and an exact total
  is computed only when prompt + completion is safe-integer consistent.
- **Cost estimation:** the gateway catalogue carries per-model re-costing (a
  model that is re-costed reaches the selector through `models-updated`);
  estimated cost = input tokens × input price + output tokens × output price
  from that catalogue. No local price table is kept; the catalogue is the
  single price source.

### 11.2 Idle resources and reclaim

| Resource | TTL / lifetime | Reclaim mechanism |
|---|---|---|
| Connector handle (channel) | 900,000 ms (15 min) idle | registry sweep every 60,000 ms closes it with `CloseReason: ttl` |
| Handle lock waiter | 60,000 ms | rejected with `HandleBusy('timeout')`; no waiter left behind |
| Deep-link pending URL | bounded queue of 16 | refused when full; consumed on claim |
| E2B sandbox | lifetime chosen at create | expires and is deleted; the E2B key has `expires_at` and is re-minted when expired or refused |
| OIDC discovery / JWKS cache | 3,600,000 ms (1 h) | re-fetched on TTL; in-memory only |
| OIDC sign-in session | 43,200,000 ms (12 h default, max 168 h) | cookie `Max-Age` expires it; sign-out clears it |
| Browser SSE streams | page / fiber lifetime | aborted by the fiber disposer; page unload closes them |
| Audit trail file | no plugin-owned retention | rotation belongs to the collector that reads `$DSH_HOME/audit.jsonl`; the plugin does not delete records |

There is no long-lived idle resource created by the plugin set; every object
with a lifetime above has a TTL or a close reason.

### 11.3 Elastic downgrade

The plugin set has **no independently elastic object**: it runs inside one DSH
host process per machine and has no replica set, scheduler or autoscaler. The
elasticity of the deployment is therefore the host's decision, not the
plugin's; no HPA or low-peak downshift exists here (no elastic object →
not applicable by design). Capacity changes happen by mounting/removing a
profile, which is a configuration action, not an autoscaling rule.

### 11.4 Resource matching

Specifications come from a **single source**: the provider catalogue — cloud
product catalogue and pricing API for cloud resources, the gateway model
catalogue for models, the sandbox template (`default` for E2B). The repository
keeps no duplicated specification table; a configuration names a template or
catalogue entry. Sizing rule for capacity planning: peak allocation ≤ 70% of the
chosen specification, mean utilization ≥ 30%, so a chosen size is neither
over-provisioned nor saturated.

---

## 12. Evidence and verification

The numbers above are reproducible from the repository:

- `coverage/clover.xml` (2026-11-09 snapshot) — coverage figures in §2;
- `.github/workflows/ci.yml`, `scripts/check-packages.mjs`,
  `scripts/aggregate.mjs`, `scripts/bump-version.mjs`, `lefthook.yml` — §8;
- `packages/aishell-connectors/src/{identify,locks,registry,record}.ts` —
  timeouts, TTL, lock wait, close reasons;
- `packages/aishell-llm/src/{adapter,translate}.ts` — retry ladder, retryable
  codes, usage parsing;
- `packages/aishell-oidc/src/{discovery,jwks,protocol,session}.ts` —
  OIDC timeouts, TTL, cookie attributes, ID token checks;
- `packages/aishell-e2b/src/{index,sandbox-key}.ts` — request timeout and
  key expiry / re-mint;
- `packages/aishell-audit/README.md`, `packages/aishell-audit/src/` — audit
  record fields and sink;
- `packages/credentials-store/README.md` — backend priority, encryption,
  failover and tombstones;
- `packages/aishell-share/README.md`, `src/route.ts`, `src/truncate.ts` —
  share validation, abort and import ordering;
- `packages/aishell-recents/README.md` — recents cap and persistence;
- `packages/aishell-qr/README.md`, `src/qr.ts` — path and overwrite refusals.
