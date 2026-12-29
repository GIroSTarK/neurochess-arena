# Identity, credentials, and private history

The [architecture overview](../architecture.md) defines the authority boundaries. This contract owns authenticated and guest principals, browser identity changes, provider-key lifetimes, and private-history/account deletion.

## Authentication and guest sessions

The API's `auth` service uses Better Auth and the stable Drizzle adapter from the server-only database package. Generated user, account, session, verification and rate-limit tables share the PostgreSQL migration journal.

Fastify exposes the [account allowlist](../../apps/api/src/auth/operations.ts) with strict shared schemas. Clients cannot select identities, profile fields, callback destinations, scopes, direct ID tokens or linking data in auth requests. Keep Better Auth's profile mutation, token/account enumeration, account linking (implicit and explicit) and built-in deletion disabled.

### Profiles and gameplay access

The private [profile API](../reference/http-api.md#profile-api) derives the owner from the session. A sparse `profiles` row stores the display and normalized username and the avatar-removal preference. A missing row or null username requires onboarding for every method. PostgreSQL enforces [syntax, reserved names](../product.md#usernames-and-avatars), lowercase correspondence and normalized uniqueness.

Profile writes lock the auth user, then recheck the exact unexpired session. A failed claim preserves the prior name and avatar. Profiles cascade on account deletion and never identify game owners or seats.

On every read, revalidate the initial auth-user image against the linked Google or GitHub method. Return only username, completion and safe avatar metadata with fallback initials. Invalid metadata or failed image loading uses initials. The API never fetches images or accepts a client URL or provider identity. Removal atomically clears the image and sets the preference so later sign-ins cannot restore it.

Account game and provider operations require a valid session. A signed-in account with an incomplete username returns `403 PROFILE_REQUIRED`. Invalid sessions return `401`. These checks also apply when opening a saved game. Command checks run under the account lock and at AI retry/outcome boundaries. Server controller cleanup uses stored ownership to pause abandoned games even if the owner's profile is incomplete.

### OAuth

Better Auth manages authorization URLs, PKCE, signed state cookies, state expiry and consumption, code exchange and session creation. An API plugin records the selected provider in server-controlled state and checks the binding and any callback issuer before exchange. Use PostgreSQL state with a host-only cookie and keep the library's cookie check enabled. Follow the [GET callback and redirect contract](../reference/http-api.md#google-and-github-oauth). Discard provider descriptions and raw URLs when mapping errors.

Validate the [provider identity and verified email](../product.md#google-and-github-sign-in) before account creation. A unique `(provider_id, account_id)` index prevents duplicate ownership during concurrent sign-ins. Retain the immutable binding, required local email and verification state, and validated initial HTTPS avatar. Names start empty. Returning sign-ins preserve local email and profile.

- Google requests `openid email profile` with online access and no incremental grant expansion. GitHub requests only `user:email` and uses public profile fields for its subject and avatar.
- Account-write hooks strip access, refresh and ID tokens, scopes and token expiry metadata. Keep provider account cookies and token read/refresh endpoints disabled. Token encryption remains enabled as defense in depth.
- Recovery hooks prevent adding a password to an OAuth-only account and preserve the generic reset acknowledgement.

### Passwords and email

Better Auth owns password hashing, verification, reset tokens and session revocation under the [email lifecycle policy](../product.md#emailpassword-lifecycle). The API owns localized mail and response copy and injects the sender. Tests inject isolated mailboxes. Runtime supports only the [configured transports](../development.md#email-delivery).

Collect messages in request-local callbacks and dispatch after successful commit, outside database locks and the library's callback-error suppression. Neither mail nor transport exceptions enter telemetry. Observer errors cannot change responses. The [delivery contract](../reference/http-api.md#email-delivery-setup) covers acknowledgements, logging, shutdown and explicit resend. Delivery does not affect acknowledgement timing, though database and password processing time can vary.

Email sign-in, password-reset initiation/completion, email verification, account deletion and sign-out resolve the account through Better Auth, then lock its user row and execute the auth handler on that same transaction's adapter. This serializes password verification/session creation with password replacement/session revocation and account game commands across API instances: a sign-in checking the old password cannot escape a completed reset, and a revoked session cannot authorize a later command. Reset token consumption, password replacement, and session deletion commit together; library server-error responses cause rollback. The database package owns the lock and transaction; the API owns request validation and response handling.

Construct [email links](../reference/http-api.md#emailpassword-api) from validated origins. Verification targets the API. The reset link targets `${WEB_ORIGIN}/auth/reset-password#token=…`. Scrub the fragment before routing and submit the token only in the reset POST body. Keep links and tokens out of logs, analytics, persisted state and referrers. Library reset redirects stay closed. Email initiation and completion never inherit a different account's cookie or start a session.

### Account sessions

Account session lookup returns only user ID/email/verification state, expiry and an opaque generation, or `null`. The API derives the generation from the random session UUID with a purpose-specific SHA-256 digest. The generation stays in page memory and grants no authority. Internal session IDs, tokens, provider accounts, raw names/avatars, IPs and user agents never enter application JSON.

Compare `user.id` and `session.generation` across [session reads](../reference/http-api.md#account-sessions). Renewal preserves this pair and updates expiry. A new sign-in ends the previous controller and key lifetime even for the same account. Bind each [profile request](../reference/http-api.md#profile-api) to the observed session and send the expected account UUID. The profile response contains neither identifier.

A separate account resolver verifies the signed cookie against PostgreSQL on every call and returns an internal principal with user and session IDs, never its token. It neither refreshes sessions nor falls back to a guest. Game ownership uses the immutable user ID; validity requires that exact session to still belong to the user and remain unexpired. Another valid session cannot preserve a revoked device's authority.

Use [configured origins and the server secret](../development.md#environment-contract). Account cookies are host-only, Secure, HttpOnly and SameSite=Lax for top-level OAuth callbacks. Disable cookie session caching. Sessions last seven days and renew after one day through session lookup. Fastify preserves every Set-Cookie header and [expires stale account session cookies](../reference/http-api.md#account-sessions) on a successful null session read. It requires the exact web Origin for auth POSTs and retains Better Auth's CSRF and origin checks.

Apply database-backed limits per verified client IP and endpoint in addition to the [process-wide limits](../reference/runtime.md#request-and-socket-limits) and [proxy rules](../reference/runtime.md#proxy-trust). Each admission updates the last-request time. The count resets after a full window without an admission. Rejections do not extend the wait.

| Endpoint                                                              | Requests per window                        |
| --------------------------------------------------------------------- | ------------------------------------------ |
| Registration, verification resend, reset initiation, account deletion | 3 per minute                               |
| Email or OAuth sign-in, reset completion                              | 10 per minute                              |
| OAuth callbacks                                                       | 30 per minute                              |
| Session lookup                                                        | 60 per second to allow ongoing observation |
| Other auth endpoints                                                  | 100 per minute                             |

Auth responses are uncached and use a no-referrer policy. Errors use localized application codes/messages, library console logging and telemetry are disabled, and unknown auth request paths are masked because protocol tokens can appear in path segments. Sign-out verifies that the session is no longer valid before acknowledging success, including when the library catches a database deletion error.

### Guest sessions and identity precedence

Guests explicitly bootstrap an opaque 256-bit token in a host-only Secure, HttpOnly, SameSite=Strict cookie before creating a game. Only its SHA-256 digest is stored with an internal guest UUID. Bootstrap reuses valid identities. Other endpoints reject missing or expired guest identities. Exact-Origin POST enforcement and credentialed CORS complement the cookie policy. See [ADR-0006](../decisions/0006-guest-owned-game-commands.md).

[Renewal](../../apps/api/src/guests/service.ts) extends the [inactivity deadline](../development.md#environment-contract) without rotating the token. The database expiry and browser cookie `Max-Age` run separately.

| Activity                                                              | Database expiry                                          | Guest cookie                                                    |
| --------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| Explicit bootstrap                                                    | Renew a valid guest or create a new one                  | Set full lifetime                                               |
| [HTTP guest authentication](../../apps/api/src/guests/http.ts)        | Renew on authentication, before principal rate admission | Refresh after rate admission, even if the operation later fails |
| [Room socket upgrade](../../apps/api/src/realtime/routes.ts) as guest | Renew on authentication                                  | Unchanged                                                       |
| Socket subscription, delivery checks, presence and heartbeats         | No renewal. Protected delivery checks expiry             | Unchanged                                                       |
| Account observation or anonymous invitation resolution                | Unchanged                                                | Unchanged                                                       |

An open socket cannot keep the browser cookie alive. A reconnect requires the original cookie and a still-valid database record.

Both identity kinds require database validity for reads. Commands lock the identity before the game and recheck validity after both lock waits. AI reservation, dispatch/retry, and outcome checks use the same command preparation. The absence sweeper derives the guest or account owner from persisted metadata and locks that identity. It may discard an attempt or pause an abandoned AI game after every session expires. It cannot renew a session or dispatch inference.

In [all game modes](../product.md#game-modes), a valid account takes precedence. Never combine its authority with a guest cookie. HTTP identity assertions and the [socket expectation](rooms.md#room-transport-and-browser-entry) only reject mismatches. Follow the [guest fallback rules by route](../reference/http-api.md#common-http-conventions) for stale account cookies.

Game and provider bodies cannot claim identity IDs or kinds.

### Browser identity changes

Follow [identity observation and disposal](browser.md#identity-lifetimes) before mounting game controllers and after any change. Browser game and provider requests send both assertions. Profile and sign-out requests send the observed account UUID. Invalidate private state, keys, controllers and pending results before resolving a replacement.

Follow [account intent transitions](browser.md#identity-lifetimes) on cookie loss, reload or unavailable storage. Keep private records, account IDs, secrets and [return targets](../reference/browser.md#account-ui) out of storage under the [private data rules](browser.md#private-data). OAuth returns to Arena.

## Credential lifecycle

### Session-only credential

Each AI seat uses a session-only key or an explicitly selected saved reference. Keep sources in [isolated page memory](browser.md#state-ownership). Remove them on replacement, explicit clearing, identity loss, departure, refresh, close or `pagehide`. A page restored from the back/forward cache requires fresh choices.

Add the selected source only to the current discovery or turn body. Configuration and receipts contain no credentials. The API uses the raw key only for that request and never stores or logs it. Follow the [HTTPS policy](../development.md#environment-contract) and [ADR-0004](../decisions/0004-bring-your-own-key-security.md).

Only explicit Load models or Start may bootstrap a guest in AI setup. A key or provider change cancels obsolete discovery and clears incompatible selections. A [confirmed Start](browser.md#start-handoff) transfers the credential lifetime to the game. After uncertainty, [check the unfinished game](../reference/frontend-integration.md#game-commands) before another Start.

### Saved credential

1. Only an authenticated user may opt in to saving a key.
2. The API encrypts the key with authenticated encryption before database insertion.
3. The database stores ciphertext and required cryptographic metadata, never the plaintext key.
4. The encryption key lives in deployment secret storage, separately from PostgreSQL.
5. Reads return masked metadata only. Online decryption requires an authorized provider call. The [offline maintenance tool](../credential-rotation.md) verifies and re-encrypts records with writers stopped.
6. Users can revoke individual saved keys, clear credentials, or delete the account.

The [credential envelope ADR](../decisions/0013-encrypted-provider-credentials.md) defines AES-256-GCM, versioned key identification and owner/provider/record authentication. The database repository accepts encrypted fields only, and metadata queries never select ciphertext. Every management transaction locks the auth user before credential rows and checks the exact session both after the lock and after the operation; expiry during a row/index wait rolls back changes. This shares the auth/game revocation lock. Profile onboarding is not required to manage or delete saved keys.

The composite `(user_id, id)` primary key scopes credential IDs to an account. Each insert receives a random UUID generation from PostgreSQL. Match the owner, ID and [generation](../decisions/0022-saved-credential-generations.md) for individual revocation and provider use. Offline re-encryption preserves the generation. Management never decrypts. See the [credential API](../reference/http-api.md#saved-credential-api) for save limits, conflict handling and metadata.

Under [ADR-0014](../decisions/0014-saved-credential-dispatch-and-revocation.md), the resolver reads the matching envelope for the selected generation and provider after account, profile and applicable game, seat and controller authorization. The AI reservation transaction pins the encrypted envelope or its absence in request memory only. Each save uses a fresh nonce, so a late save under the same ID cannot authorize discovery, inference or an automatic retry for that command.

Discovery and each inference attempt independently resolve the envelope, recheck the session and decrypt in a short transaction. Plaintext is scoped to that operation. Every upstream request, including each discovery page, rechecks authorization and envelope equality before dispatch outside the transaction. Already-dispatched results must still pass the session, revision, reservation and controller checks. See the [revocation policy](../product.md#saved-credential-use-and-revocation).

All request logging and exception reporting must redact credential fields, authorization headers, cookies, URLs with tokens, and provider secrets.

Browser key management uses the [typed client](../reference/frontend-integration.md) and binds each request to the observed account. Follow the [credential refresh rules](browser.md#ai-game-session) and [credential UI](../reference/browser.md#credential-ui). Removing a selection invalidates its model list or requires a fresh choice while paused. A metadata refresh never re-enters gameplay.

## Private history and account deletion

[Private history](../reference/http-api.md#private-game-history) uses bounded keyset pagination over terminal games. A read-only repeatable-read transaction checks session and profile, selects one page plus a lookahead row and batches participant reads. Validate lifecycle and configuration without loading PGN, moves or invocations. Opening the private game performs full-history restoration.

Use the partial index for the solo owner query and retained access for shared games. Anonymization cannot duplicate rows or change terminal order. Preserve PostgreSQL microseconds and UUID in the cursor. A cursor never grants access.

Every account history deletion acquires the [shared-room gate](rooms.md#shared-room-write-order) before the requester account lock, even for a solo game. For a single entry, check access before locking the game and verify terminal state under the lock. For a history clear or account deletion, lock affected shared games in ascending UUID order, then [delete owned solo games](../../packages/database/src/account-removal.ts) in bulk. The account lock serializes solo writes without pre-locking solo rows in UUID order. History deletion repeats the owner and terminal predicates. Account deletion covers unfinished games too.

Dependent records cascade. Shared history deletion removes only the requester's access and samples unless the [last-access rule](../product.md#shared-room-retention) permits physical cleanup. Session and profile checks after waits and before commit protect both history paths. No deletion receipts or tombstones are needed.

An in-progress read can finish with its consistent pre-deletion view. A later request cannot read removed records. A late provider result can update only its own surviving attempt under the existing execution checks. Removing room access also stops protected socket delivery. Follow [browser cache eviction](browser.md#identity-lifetimes) after deletion.

### Account deletion

Only the [application-owned endpoint](../reference/http-api.md#account-deletion) can initiate deletion. Reject a mismatch between the observed account UUID and cookie before deletion. Under [ADR-0015](../decisions/0015-atomic-account-deletion.md) and the [shared-room lock order](rooms.md#shared-room-write-order), run one transaction.

1. Take the shared-room gate before the auth-user lock. Use Better Auth session middleware without renewal and verify exact session expiry and [sign-in freshness](../product.md#private-history-and-deletion).
2. Apply [room retention](../product.md#shared-room-retention) to owned and joined rooms. Remove owned solo games and account-bound recovery records, then delete the user. Foreign keys cascade through profiles, credentials, sessions and login methods.
3. Recheck authorization deadlines after all cascades. A savepoint rolls back data removal on failure while preserving the outer rate-limit counter for rejected identity checks. Clear cookies only after commit.

The same account lock orders game commands, controller renewal, provider retries and results, credential writes, password sign-in and reset operations. Keep upstream calls outside the transaction.

Verification runs under the account lock. Email JWTs must match the original account UUID and current email owner, so they cannot authorize a replacement account. Explicitly delete password recovery records by user ID because they have no foreign key. With linking disabled, unassociated OAuth state and IP/endpoint rate limits contain no account reference.

Use [identity change handling](#browser-identity-changes) across tabs. Polling, focus and server authorization cover other devices. A missing session after a lost acknowledgement cannot confirm deletion.

### Reconciling restored data

Keep the restore isolated throughout reconciliation and verification. Reconstruct changes since the backup from authoritative records. Keep access closed if evidence is incomplete or a mailbox, sign-in method or identity binding remains unresolved. Never match accounts by email alone.

The [offline CLI](../../apps/api/src/operations/reconcile-cli.ts) takes one private JSON manifest of at most 1 MiB. Supply `DATABASE_URL` with [verified TLS](../development.md#database-tls-checks) and `RECOVERY_ISOLATED=true` in the process environment. The database name must be `nc_restore_` followed by 32 lowercase hex digits. The [transaction](../../packages/database/src/recovery-repository.ts) checks once for other connected clients. The operator must prevent new connections.

Use manifest v2. Each list accepts up to 10,000 entries. Deduplicate UUIDs in `invalidatePasswords` and exclude anyone in `accounts`. Account removal runs first. The number of updated password bindings must equal the list length or the transaction rolls back. All IDs are UUIDs. Only `guests` and `invitations` may be omitted. Each defaults to an empty list. Never include passwords, hashes, keys, tokens or links.

| Field                 | Required value or list entries             | Effect in the main transaction                                                                                                                                                                                           |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `confirm`             | `"reconcile-isolated-restore-v2"`          | Reject any other manifest version.                                                                                                                                                                                       |
| `accounts`            | Deleted user IDs                           | Apply [account deletion](#account-deletion), preserving the other participant's entitlement.                                                                                                                             |
| `invalidatePasswords` | Surviving user IDs whose passwords changed | Clear restored hashes, retaining the password method and verification state for a fresh reset. Missing or ambiguous bindings abort reconciliation under [ADR-0020](../decisions/0020-restored-password-invalidation.md). |
| `history`             | `{ userId, gameId }`                       | Delete owned solo history or remove that user's shared access and samples. An unfinished game aborts reconciliation.                                                                                                     |
| `credentials`         | `{ userId, credentialId }`                 | Delete the matching saved provider credential.                                                                                                                                                                           |
| `guests`              | Guest session IDs                          | Expire only the listed guest sessions.                                                                                                                                                                                   |
| `invitations`         | Game IDs                                   | Clear outstanding invitations for those games and advance each affected game revision.                                                                                                                                   |
| `invalidateSessions`  | `true`                                     | Delete all account sessions and all database verification records, including password reset tokens.                                                                                                                      |

[Signed email verification links](../../apps/api/src/auth/verification.ts) can survive deletion of the verification records. A valid signature, unexpired token and matching account UUID and email can still authorize verification.

Build from the repository root with `npm run build`. The CLI reads the process environment directly. Leave `NODE_TLS_REJECT_UNAUTHORIZED` unset. Set `manifest` to the path of the private file.

```sh
node apps/api/dist/operations/reconcile-cli.js "$manifest"
```

Require exit zero and a `restore_reconciliation` event with `status: "success"`. One [bounded shared-room cleanup pass](rooms.md#shared-room-write-order) runs **after commit**. On failure or lost acknowledgement, check committed changes before retrying. Even on success, verify the manifest against authoritative records and independently count remaining eligible rooms after the CLI disconnects.

```sql
SELECT count(DISTINCT g.id) AS pending_rooms
FROM games g
JOIN game_participants p ON p.game_id = g.id
JOIN guest_sessions s ON s.id = p.guest_session_id
WHERE g.mode = 'human_vs_human' AND g.state IN ('completed', 'aborted')
  AND s.expires_at <= clock_timestamp()
  AND NOT EXISTS (SELECT 1 FROM room_history_access a WHERE a.game_id = g.id);
```

If rooms remain, keep traffic blocked while the isolated API runs further cleanup passes. Recheck for zero and investigate persistent failures. Never replay a deletion manifest solely to drain the backlog.

Before [production deployment](../roadmap.md#production-deployment), define and rehearse how to handle still-valid verification links and reconcile privacy changes outside the manifest, including avatar removal. Verify the resulting access and retention against authoritative records before reopening.
