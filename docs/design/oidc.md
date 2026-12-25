# OpenID Connect sign-in for the browser

Replacing DSH's process-launch token with an identity provider's own answer to
the question "who is this browser".

## 1. Background and problem

DSH's default browser authentication is a launch token printed once by the
process: whoever holds that URL is the owner, and the process cannot tell two
browsers apart. That is the right answer for a harness one person runs on their
own machine. A hosted AI Shell instance needs the other answer — a browser is
admitted on its own session, verified by an OpenID Connect provider.

**Before:** every request and upgrade was admitted on the process launch token;
two browsers sharing the URL were indistinguishable; sign-out did not clear the
browser; an access token for other resource servers did not exist.

**Scope of the change:** one plugin package (`aishell-dsh-oidc`, first
published 2026-12-15, released `0.0.45` 2026-12-22) that registers its answer in
`connection.authentication`, the registry DSH admits every request through.
Once a browser signs in, everything follows: the API bridge, the exact fetch
routes, the websocket upgrade and the index page all reach a `Peer`, each
admitted on this session rather than on the process launch token.

## 2. Configuration

| Field | Default | Meaning |
|---|---|---|
| `issuerUrl` | `https://login.aishell.openbuildlab.com` | issuer identifier; every endpoint comes from its discovery document |
| `clientId` | `aishell-dsh` | client registered at the issuer; must match the `client_id` of the registered row |
| `scope` | `openid email profile offline_access` | `openid` is added if omitted; `offline_access` makes the bearer token renewable |
| `endSessionOnSignOut` | `true` | redirect the browser to the issuer's end-session endpoint when published |
| `sessionHours` | `12` (min 1, max 168) | lifetime of one signed-in session |

The client is a **public/native** client registered with redirect URI
`<scheme>://<host>/aishell/oidc/callback`. PKCE protects the code; no client
secret is configured or shipped. An issuer that requires a confidential client
is deliberately not supported: "a secret inside a build is a secret everybody
holds".

## 3. Design

### 3.1 Routes and why they are not WebServer routes

| Path | What it does |
|---|---|
| `/aishell/oidc/sign-in` | starts one authorization and sends the browser to the issuer |
| `/aishell/oidc/callback` | verifies the ID token, signs a session cookie, returns the browser to the application |
| `/aishell/oidc/sign-out` | clears the session here, then optionally at the issuer |

All three paths — and the redirect from `/` for a page with no session — are
answered on the `webserver/request` waterfall, **never** through
`webServer.register`. Connection's trust fence refuses a request carrying
`Sec-Fetch-Site: cross-site` before any route is matched, and `auth: 'anonymous'`
does not exempt a route. Every one of these paths lies on the same navigation
chain (issuer → callback → application → sign-in), which the browser labels
cross-site. A callback registered as a route would answer 403 on every real
sign-in, after the issuer had already spent the authorization code. The
callback therefore answers with a same-origin page that replaces its own
location, rather than a `303 Location: /`, which would be followed as part of
the issuer navigation and refused.

API calls and upgrades keep the framework's refusal instead of a redirect: a
fetch following a redirect would land on issuer HTML, and an upgrade cannot
follow one.

### 3.2 Authorization flow

1. `sign-in` creates `state` (random, 32 bytes), `nonce` and a PKCE verifier,
   stores them with a short-lived authorization envelope and redirects to the
   issuer's authorization endpoint (timeout `AUTHORIZATION_TIMEOUT_MS =
   300,000 ms`).
2. `callback` accepts only the matching state; exchanges the code at the token
   endpoint with PKCE (timeout `TOKEN_TIMEOUT_MS = 15,000 ms`).
3. The ID token is verified once, at the exchange: signature against the
   issuer's JWKS, `iss`, `aud`, `exp`/`iat` (clock skew 60 s) and the `nonce`
   that this plugin sent.
4. The callback signs this plugin's own session cookie and returns the browser
   to the application.

Discovery document and JWKS are cached for `DISCOVERY_TTL_MS = 3,600,000 ms`
(1 h) and fetched with `DISCOVERY_TIMEOUT_MS = 10,000 ms` /
`JWKS_TIMEOUT_MS = 10,000 ms`.

### 3.3 The credential the browser holds

A session signed by this plugin: `HttpOnly`, `SameSite=Lax`, name
`aishell-oidc-session`, `Secure` when the listener serves TLS (following the
listener's own protocol, never a forwarded header). `Lax` rather than `Strict`
because the cookie is minted on the issuer's redirect and the page immediately
navigates to the application (a top-level GET). The ID token is not what the
browser keeps: it lives an hour, is not revocable here, and re-verifying it on
every request would put the issuer in the server's request path. The session
cookie expires on `sessionHours` and sign-out clears it immediately.

### 3.4 Bearer token for other services

`ctx.oidc.accessToken()` returns the bearer token for the issuer's resource
servers. It is stored in the credential store (it outlives the process) and
cleared on sign-out. An expired token is renewed with the refresh token grant
before it is returned. **Renewal is serialized**: the issuer rotates refresh
tokens and treats a re-presented token as replay, revoking the whole
authorization family; two concurrent renewals would break the session.

## 4. Reliability and failure

| Concern | Mechanism |
|---|---|
| Authorization flow timeout | 300,000 ms; a timed-out envelope is discarded |
| Token exchange / discovery / JWKS | 15,000 ms / 10,000 ms / 10,000 ms |
| Stale discovery | 3,600,000 ms cache TTL; re-fetched on expiry |
| Clock skew | 60,000 ms allowed on `iat`/`exp` |
| Refresh race | single-flight serialization around refresh-token rotation |
| Issuer 5xx vs refusal | token failure kind distinguishes `unreached` (5xx) from `refused` |
| Cookie loss via cross-site | `SameSite=Lax` on top-level navigation, no cross-site subrequests/POSTs |

## 5. Security properties

- **PKCE** on every authorization; the verifier never leaves the Host side.
- **State + nonce** bound to the authorization envelope; callback consumes once.
- **ID token verification** at exchange: signature, issuer, audience, expiry,
  nonce, with bounded skew.
- **No client secret in the build** — public client only.
- **Cookie flags:** `HttpOnly`, `SameSite=Lax`, `Secure` on TLS.
- **Session secret** is generated by the plugin (32 random bytes); sign-out
  clears the local session then optionally redirects to the issuer.
- Error text is bounded (300 chars) in redirects to avoid reflecting an
  unbounded issuer description.

## 6. Testing

Tests in `packages/aishell-oidc/tests` cover discovery/JWKS caching, the
authorization state machine, PKCE exchange, ID token claim and signature
checks, cookie attributes, session expiry, refresh serialization and sign-out.

## 7. Non-goals

- No confidential-client support; no client secret storage.
- No replacement of the local single-user launch token path when this plugin is
  not mounted.
- No session store of its own: the browser session is a signed cookie, not a
  server-side database row.
