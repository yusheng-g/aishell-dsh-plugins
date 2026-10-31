/**
 * Signed HTTP client — single source of truth for sign + fetch.
 *
 * All signed requests to HuaweiCloud APIs from this plugin's tools go through
 * here: openapi_request, list_existing_resources, balance_summary. Keeping the
 * sign+fetch in one place means signing headers, retries, and error handling
 * are maintained once.
 *
 * Credentials come from one of two places:
 *   - Default (no `creds` arg): the plugin's credential store, read per call
 *     via `loadCredentials`.
 *   - Explicit `creds` arg: a caller that already holds the pair.
 *
 * IAM *verification* no longer runs through here — it moved to the shared
 * `credentials-store/verify` module when `auth` moved to `aishell-credentials`.
 * This client stays the funnel for the cloud calls the tools make, which is
 * what the read-only gate below needs to cover.
 *
 * Verified end-to-end against HuaweiCloud APIs:
 *   - IAM GET /v3/projects → 200
 *   - BSS GET /v2/accounts/customer-accounts/balances → 200
 *   - BSS GET /v2/promotions/benefits/coupons → 200
 */

import { signRequest } from "./auth-signer.js";
import { signObsRequest } from "./auth-obs-signer.js";
import { loadCredentials, type Credentials } from "./credentials.js";
import { denyHttp, PermissionRefusalError } from "./permission/gate.js";

/**
 * Whether a host targets OBS (Object Storage Service).
 *
 * OBS endpoints take two forms:
 *   - Global:  obs.<region>.myhuaweicloud.com
 *   - Bucket:  <bucket>.obs.<region>.myhuaweicloud.com  (virtual-hosted style)
 *
 * The rule `startsWith("obs.") || includes(".obs.")` matches both and does not
 * match other services (ecs/rds/bss/iam never contain ".obs.").
 */
function isObsHost(host: string): boolean {
  return host.startsWith("obs.") || host.includes(".obs.");
}

export interface SignedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/**
 * Send a signed HTTP request to a HuaweiCloud API endpoint.
 *
 * The request is signed with SDK-HMAC-SHA256 (signer.ts). Host header is set
 * automatically; caller-provided headers are merged on top.
 *
 * @param creds optional explicit credentials. Omit to read the plugin store
 *        (the normal path).
 * @throws if not authenticated (call auth first) — only when `creds` is
 *         omitted and no credentials are stored.
 * @throws if read-only mode is in effect and the request is not a permitted
 *         read. The gate is unconditional — see permission/gate.ts.
 */
export async function signedHttp(
  method: string,
  url: URL,
  body: string,
  extraHeaders: Record<string, string> = {},
  creds?: Credentials,
): Promise<SignedHttpResponse> {
  // Gate before anything else — before credentials load, before signing. A
  // refused request must not be signed with the user's key, and must not
  // consume a credential lookup.
  //
  // The gate is unconditional. An earlier revision skipped it when `creds` was
  // passed explicitly, which made it a back door keyed on a parameter's shape
  // rather than on what the request actually does.
  const refusal = denyHttp(method, url);
  if (refusal !== undefined) throw new PermissionRefusalError(refusal);

  const resolved = creds ?? await loadCredentials();
  // OBS uses a separate signature scheme (V2/OBS: HMAC-SHA1+base64). Dispatch
  // by host so openapi_request transparently works on OBS endpoints without
  // callers knowing which signer to use.
  const isObs = isObsHost(url.host);
  const headers: Record<string, string> = {
    Host: url.host,
    // OBS requests may carry non-JSON bodies (XML, octet-stream); default to
    // application/json only for IAM-style requests. OBS callers can override
    // via extraHeaders.
    ...(isObs ? {} : { "Content-Type": "application/json" }),
    ...extraHeaders,
  };
  if (isObs) {
    signObsRequest({
      method,
      url,
      headers,
      body,
      ak: resolved.ak,
      sk: resolved.sk,
      securityToken: resolved.securityToken,
    });
  } else {
    signRequest({
      method,
      url,
      headers,
      body,
      ak: resolved.ak,
      sk: resolved.sk,
      region: resolved.region,
      securityToken: resolved.securityToken,
    });
  }

  const init: RequestInit = { method, headers };
  if (body) init.body = body;
  // 30s timeout — API calls should not hang. AbortSignal.timeout is available
  // in Node 20+ (our engines requirement).
  init.signal = AbortSignal.timeout(30000);
  const r = await fetch(url, init);
  const respHeaders: Record<string, string> = {};
  r.headers.forEach((v, k) => { respHeaders[k] = v; });
  return {
    status: r.status,
    headers: respHeaders,
    body: await r.text(),
  };
}
