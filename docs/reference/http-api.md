# HTTP and WebSocket API reference

Use this reference for cookie authority, requests, responses and recovery. For setup and migrations, return to the [development guide](../development.md). Browser ownership belongs in the [browser reference](browser.md); upstream normalization and pricing belong in the [provider reference](providers.md).

| Task                                            | Start here                                                                                                                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send an authorized request or handle throttling | [Common HTTP conventions](#common-http-conventions)                                                                                                                              |
| Implement account entry, profile or deletion    | [Sessions](#account-session-foundation), [email/password](#emailpassword-api), [OAuth](#google-and-github-oauth), [profile](#profile-api), [account deletion](#account-deletion) |
| Manage saved keys or terminal games             | [Credentials](#saved-credential-api), [private history](#private-game-history)                                                                                                   |
| Read a game, play a human move or export PGN    | [Shared game routes](#shared-game-routes)                                                                                                                                        |
| Run an AI game from discovery through recovery  | [AI lifecycle walkthrough](#ai-lifecycle-walkthrough), [endpoint table](#ai-provider-and-game-api), [controller](#arena-controller-api)                                          |
| Create, join or synchronize a human room        | [Room HTTP API](#private-room-http-api), [WebSocket protocol](#private-room-websocket-protocol)                                                                                  |
| Exercise local chess commands                   | [Sandbox API](#sandbox-api)                                                                                                                                                      |
| Save evaluations or interpret errors            | [Private analysis](#private-analysis-api), [logging and errors](#logging-and-errors)                                                                                             |

## Compatibility and rollout

The route tables below and the [shared contracts](../../packages/contracts/src/index.ts) describe the unversioned HTTP routes and room protocol 1. The room subscription selects `protocol: 1` for every frame on that socket. A game's `version` advances with accepted commands. Neither that revision nor a presence sequence selects a wire format.

Before the first public release, support only the current client contract. When a format changes, update the API, shared schemas, typed client, affected consumers, [contract tests](testing.md#local-iteration) and documentation together. The [migration rules](migrations.md) and [rollback checks](../operations.md#application-rollback-compatibility) still apply.

Treat a change as breaking if a supported request stops working or an existing reader can reject or misinterpret a response. This includes new required inputs, changed defaults, status or error codes, removed fields, nullability changes, new enum members, extra fields in strict objects at **any** depth, changes to authorization, revision or retry semantics, and changes to socket ordering or close behavior. An independent route or optional response header is compatible when existing readers can ignore it without losing correctness. Keep command validation strict. Never probe support by repeating a write or paid inference.

At the first public release, record the supported formats and rollback window. For subsequent releases, follow these rollout rules.

1. Deploy backward-compatible database changes and the API first, following the [stop-first rollout](../operations.md#artifacts-and-rollout). Preserve the current paths, JSON shapes and socket protocol for already loaded tabs. Verify supported clients against the new API before publishing web assets.
2. For an incompatible change, offer a parallel explicit HTTP version or opt-in projection and a separately negotiated room protocol where needed. Release a client that can reconnect and can fall back safely during rollback.
3. Keep both formats for at least the following web release and its rollback window. Retire the older one only after old tabs have a tested refresh path, pending commands can be reconciled, and rollback no longer requires it. Otherwise extend the overlap. Roll back the web first and retain API support for tabs already running the newer client.

## Private OpenAPI document

Run `npm run api:spec` to generate and validate `dist/openapi.json` locally. The OpenAPI 3.1 document covers production client HTTP operations with all configurable auth features enabled. The [auth allowlist](../../apps/api/src/auth/operations.ts) expands the Fastify wildcard into individual operations, including each OAuth callback. Probes, internal monitoring, development Sandbox and the [room WebSocket protocol](#private-room-websocket-protocol) are excluded. The API serves no Swagger UI or specification endpoint.

Use the shared Zod validators for cross-field checks such as callback parameter exclusivity and game-state invariants. The document describes wire shapes. The [compatibility policy](#compatibility-and-rollout) and endpoint-specific recovery rules still apply. See [contract verification](testing.md#openapi-verification) when changing an operation.

## Common HTTP conventions

Browser clients use `credentials: "include"`, validated JSON and page-memory request state. Mutating POSTs require `Content-Type: application/json` and an `Origin` exactly matching `WEB_ORIGIN`, including command-line clients. Use HTTPS for live credentials. The [local development exception](../development.md#environment-contract) permits HTTP on `localhost` with fixtures. Private responses are `Cache-Control: no-store`; callers must not persist credentials, session tokens or private game state in browser storage. Each endpoint's strict shared schema defines allowed fields; reject unknown fields rather than forwarding them.

The web clients for protected game, room, provider and analysis routes send both identity headers on every read and command. Invitation resolution is anonymous. Cookies remain the sole source of authority. Every client must send the expected account UUID for [history deletion and clearing](#private-game-history), [saved credential writes](#saved-credential-api) and [account deletion](#account-deletion). On other routes these assertions are optional and guard against stale tabs and implicit guest fallback.

| Header                          | Account client        | Guest client | Purpose                                                                                                                                  |
| ------------------------------- | --------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `X-Neurochess-Identity`         | `account`             | `guest`      | Account intent requires sign-in even if the browser has removed an expired cookie. Guest intent cannot override a valid account session. |
| `X-Neurochess-Expected-Account` | Observed account UUID | `guest`      | Rejects a cookie-derived identity different from the one the page observed, preventing a stale tab from acting on a replacement account. |

Missing a required UUID or sending a malformed value (including `guest` where a UUID is required) returns `400`. An identity mismatch returns `401` without acting on the replacement identity. Use the account observed when the user chose the action. A valid account takes precedence over a guest cookie. An invalid account cookie fails closed without explicit guest intent and always fails on [protected room routes](#private-room-http-api). Neither header creates a guest or chooses an arbitrary account. Sign-out and account deletion use the `AUTH_*` error family. Auth entry flows do not inherit an existing account's authority. See the [identity architecture](../architecture/identity-and-credentials.md#authentication-and-guest-sessions) and the endpoint-specific profile requirements below.

Sandbox creation/discovery and shared routes targeting a stored Sandbox game use its original guest cookie and ignore these identity assertions. Browser WebSockets use the [subscription expectation](#private-room-websocket-protocol) because they cannot carry these custom HTTP headers.

All HTTP clients handle application `429` responses using the [request and socket policy](../operations.md#request-and-socket-limits): honor the exposed integer `Retry-After`, preserve command IDs and require explicit retries for writes. Read polling backs off. Provider quota failures are separate provider results. The same limits apply in development and tests; only the API composition test seam can inject budgets/time. Test forwarded client-IP behavior with the production rehearsal, following the [environment contract](../development.md#environment-contract).

Shared wire definitions are the source for complete field shapes: [game snapshots and commands](../../packages/contracts/src/game.ts), [AI configuration](../../packages/contracts/src/ai-game.ts), [discovery and turn requests](../../packages/contracts/src/ai-http.ts), [model descriptors and provider failures](../../packages/contracts/src/provider.ts), [invocations](../../packages/contracts/src/invocation.ts), and [room messages](../../packages/contracts/src/room-realtime.ts). The [logging and errors](#logging-and-errors) section describes safe error envelopes. For a complete request sequence, follow the [AI lifecycle walkthrough](#ai-lifecycle-walkthrough).

### Request body limits

These POST routes have smaller JSON body limits than the [process-wide limit](../operations.md#probes-and-acceptance). Field and item limits in the shared schemas still apply.

| POST routes                                                                                                     | Maximum body |
| --------------------------------------------------------------------------------------------------------------- | -----------: |
| [Authentication bridge](#account-session-foundation) under `/api/auth/`, including account deletion             |       16 KiB |
| [Profile](#profile-api) and onboarding                                                                          |        4 KiB |
| [Credential save](#saved-credential-api)                                                                        |       16 KiB |
| Credential revoke and clear                                                                                     |        1 KiB |
| [Individual game deletion and history clear](#private-game-history)                                             |        1 KiB |
| [Room creation operation, creation, invitation resolution, join and invitation changes](#private-room-http-api) |        1 KiB |
| [Private analysis upload](#private-analysis-api)                                                                |       64 KiB |

### Guest bootstrap

For guest play in the [public modes](../product.md#game-modes) or the development Sandbox, send `POST /guest-session` with `{}` once on explicit user action. Success returns `200 { "status": "ready" }` and sets the guest cookie. Serialize first use and wait for that cookie. A valid guest is reused. Only bootstrap may replace an expired identity. A replacement cannot recover the old guest's games.

A `401` during guest discovery indicates an absent or expired session. Never bootstrap during an entry read. See [guest authority](../architecture/identity-and-credentials.md#authentication-and-guest-sessions) for renewal and account precedence.

## Account session foundation

`GET /api/auth/get-session` accepts no query fields and returns `{ user: { id, email, emailVerified }, session: { expiresAt, generation } }`, or `null` for a missing, forged, expired, or revoked session. The response excludes internal session IDs, tokens and provider/profile metadata.

Compare `user.id` and the opaque `session.generation` in page memory. Renewal updates `expiresAt` while preserving the generation, controller and page keys. A new sign-in changes the generation even for the same account. On a change or session loss, cancel old work and clear private state. The marker grants no authority. Never persist it or send it as a credential.

`POST /api/auth/sign-out` requires JSON `{}`, the exact `WEB_ORIGIN` and no query fields. It invalidates the session identified by the cookie and clears auth cookies. Without an expected-account assertion, sign-out is idempotent and returns `200 { success: true }` even if the cookie is absent. The web client sends `X-Neurochess-Expected-Account` with the displayed account UUID. A missing session or mismatch then returns `401 AUTH_UNAUTHORIZED` without revoking or clearing a replacement session. [Account deletion](#account-deletion) always requires a valid session.

Both session lookup and sign-out use `credentials: "include"`, `Cache-Control: no-store`, localized `AUTH_*` errors, and `Referrer-Policy: no-referrer`. Preserve every returned Set-Cookie header in server integrations.

The [email lifecycle endpoints](#emailpassword-api) below are available when an email sender is configured, and the [OAuth endpoints](#google-and-github-oauth) when the selected provider is configured. Other auth paths remain unavailable. The server account resolver supplies account authority to the [game API](#ai-provider-and-game-api); Sandbox retains guest authority. Cookie caching and account linking are disabled; built-in deletion stays disabled in favor of the application-owned [account deletion](#account-deletion) path. Session lifetime, cookie policy, and endpoint protections are described in [authentication architecture](../architecture/identity-and-credentials.md#authentication-and-guest-sessions).

See [local account setup](../development.md#local-account-services), [auth schema generation](../development.md#migrations) and [account acceptance tests](testing.md#account-lifecycle-acceptance).

### Account deletion

Account deletion requires a sign-in within the last five minutes, even after session renewal. It is available before profile onboarding. See the [product deletion and shared-retention rules](../product.md#private-history-and-deletion) for the effects on solo and shared games.

`POST /api/auth/delete-account` requires JSON `{ confirm: true }`, no query fields, the exact `WEB_ORIGIN`, a valid account cookie and `X-Neurochess-Expected-Account` from every client. Send the UUID observed when confirming deletion, from `user.id` in the session response. The cookie identifies the account. The header only checks that the account has not changed.

- A missing or malformed assertion, including `guest`, returns `400 AUTH_INVALID_REQUEST`.
- A missing, invalid, revoked or mismatched session returns `401 AUTH_UNAUTHORIZED`. A mismatch leaves the replacement session intact.
- A valid session outside the sign-in window returns `403 AUTH_REAUTH_REQUIRED`.
- Success returns `{ success: true }` with auth-cookie removal after the database transaction commits.

The endpoint has a three-per-minute IP limit and never accepts a target account ID in the body. The library `/delete-user` and `/delete-user/callback` routes stay unavailable.

Only a successful deletion response confirms deletion. A missing session after a lost acknowledgement cannot establish the outcome. Do not retry automatically. The [recovery policy](../recovery.md#reconcile-and-validate-before-reopening) requires post-snapshot deletion and revocation reconciliation.

Verification links include a signed account UUID. Older links without that binding require **Resend verification link**. The [account deletion transaction](../architecture/identity-and-credentials.md#private-history-and-account-deletion) owns cleanup and late-work handling.

### Email delivery setup

Configure [SMTP](../development.md#email-delivery) before using the email routes. The default disabled transport leaves guest access, session lookup and sign-out available.

SMTP delivery starts after successful auth commit, with bounded connection/greeting/socket timeouts and no automatic send retry. Initiation responses acknowledge receipt without waiting for SMTP or reporting whether an address triggered delivery; display neither “email sent” nor “email delivered.” On failure, the API logs only the fixed `auth_email_delivery_failed` event with its request correlation. Recipients, links, tokens, and raw sender diagnostics are excluded. Graceful shutdown waits for dispatched mail. Abrupt termination can lose in-flight delivery, so users should wait a minute and request a new link if no email arrives. SMTP acceptance does not guarantee inbox delivery. A registration account can already exist after a send failure: recover with verification resend.

### Email/password API

All POSTs require JSON, the exact `WEB_ORIGIN`, and no query fields. Requests are strict: unknown fields, including callback URLs, profile names, and user IDs, are rejected. Success bodies never contain a session token, user profile, or reset/verification token. Fetch session details separately through the safe session endpoint.

| Endpoint                                 | Request                       | Success                                                   |
| ---------------------------------------- | ----------------------------- | --------------------------------------------------------- |
| `POST /api/auth/sign-up/email`           | `{ email, password }`         | `200 { status: "accepted", message }`; no session         |
| `POST /api/auth/send-verification-email` | `{ email }`                   | Same generic acknowledgement                              |
| `GET /api/auth/verify-email`             | Query `{ token }`; email link | `303` to `${WEB_ORIGIN}/?auth=email-verified`; no session |
| `POST /api/auth/sign-in/email`           | `{ email, password }`         | `200 { success: true }` plus account cookie               |
| `POST /api/auth/request-password-reset`  | `{ email }`                   | Same generic acknowledgement                              |
| `POST /api/auth/reset-password`          | `{ token, newPassword }`      | `200 { success: true }`; revokes all existing sessions    |

The [product policy](../product.md#emailpassword-lifecycle) defines password length, verification requirements, expiry, replay, and explicit sign-in. The internal Better Auth name starts empty; profile onboarding collects the public username. Wrong credentials, unverified email, invalid/expired tokens, throttling, and authentication-service failure use localized `AUTH_*` codes; never display raw library errors. Recipient-specific email failures do not change initiation acknowledgements. Reset token consumption, password changes, and session revocation commit together. A server failure rolls them back; after an uncertain network result, a new reset request remains the recovery path if the token was already consumed. No success is acknowledged if session revocation fails.

Verification tokens occur only in the API email callback query and are removed from successful onward navigation. Reset email links use the fixed web path `/auth/reset-password` and a `token` fragment; the token belongs in the reset POST body, never a subsequent query or redirect. The account UI consumes and removes the reset fragment before rendering, then sends it only in the reset POST body. Invalid or expired verification links opened as HTML navigation redirect to a token-free `/?auth=verification-error&code=AUTH_*` page; JSON clients retain structured errors. All auth responses use `no-store` and `no-referrer`. Do not paste real links, passwords, or cookies into logs, shell command history, or bug reports.

### Google and GitHub OAuth

Configure the [OAuth clients and callback URLs](../development.md#oauth-clients) for each enabled provider. The API fixes redirect targets using the validated origins.

| Endpoint                                                           | Request                                                                             | Result                                                                              |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `POST /api/auth/sign-in/social`                                    | JSON `{ provider: "google" \| "github" }`, exact `WEB_ORIGIN`, credentials included | `{ url }` plus a state cookie; navigate to that URL in the same browser             |
| `GET /api/auth/callback/google` or `GET /api/auth/callback/github` | Provider authorization code/error and state, with the original state cookie         | `303` to `${WEB_ORIGIN}/?auth=signed-in`, or `/?auth=oauth-error&code=AUTH_OAUTH_*` |

The initiation schema rejects extra fields: no caller callbacks, scopes, direct ID tokens, linking data, or profile fields. GET callbacks accept bounded protocol fields; POST callbacks are unavailable. The authorization URL necessarily carries OAuth state to the provider; do not log or persist it. Onward navigation contains no code, state, provider description, token, or caller-selected URL. Error codes distinguish cancellation, unavailable verified email, an existing-account conflict, and other failures; display localized copy, never provider prose. Fetch `/api/auth/get-session` to confirm success. The account UI supplies both provider entry points and localizes these callback outcomes.

## Profile API

All profile routes require a valid account cookie (`credentials: "include"`). They derive the owner from the session, so the body and query cannot supply a user ID, email, provider identity or URL. Guests cannot read or mutate profiles. Responses use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. POSTs require JSON within the [body limit](#request-body-limits), the exact `WEB_ORIGIN` and no query fields.

| Method and path            | Request                                     | Result                                                                                      |
| -------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET /profile`             | No query fields                             | Own username, completion and avatar metadata                                                |
| `POST /profile/onboarding` | `{ username, avatar?: "remove" }`           | Atomically claim a username under the [product policy](../product.md#usernames-and-avatars) |
| `POST /profile`            | Nonempty `{ username?, avatar?: "remove" }` | Rename and/or permanently remove the imported avatar                                        |

Success returns `{ username: string | null, completed: boolean, avatar }`. An initials avatar is `{ source: "initials", initials }`; a provider avatar adds a validated `url` and uses `source: "google" | "github"`. Initials use the first two username characters in uppercase, or `?` before onboarding. The initial URL must belong to an actual linked provider: `googleusercontent.com` or one immediate subdomain for Google, or exactly `avatars.githubusercontent.com` for GitHub. It must use HTTPS without credentials, a nondefault port, fragment, whitespace or control characters. The API performs no image fetch or availability probe. Avatar consumers must use the initials fallback when an allowed image is unavailable and render usernames as text. Custom replacement URLs, uploads and avatar reimport are unavailable.

All authentication methods start incomplete; email/provider names never become usernames. A GET does not create a profile. Removing an avatar before choosing a username leaves onboarding incomplete. Concurrent case variants have one winner; `409 PROFILE_USERNAME_TAKEN` preserves the losing account's previous name and avatar. A successful rename releases the old name immediately. Other failures are `400 PROFILE_INVALID_REQUEST`, `401 PROFILE_UNAUTHORIZED`, `403 PROFILE_FORBIDDEN`, or `503 PROFILE_UNAVAILABLE`; display localized copy rather than response exceptions. The safe auth-session projection remains unchanged and intentionally separate from profiles.

Account game/provider operations, including reads and recovery, return `403 PROFILE_REQUIRED` until onboarding completes. Sign-out and profile access remain available. Guest and Sandbox flows remain usable. The [account UI](browser.md#account-ui) supplies shared onboarding and profile editing for all methods.

## Private game history

Use the [History screen](browser.md#private-history) for terminal games. Discover unfinished games in the public modes separately through `GET /games/unfinished` and follow [recovery by mode](../product.md#recovery-by-mode).

`GET /games/history` requires a valid account session and completed profile, with the same expected-account assertion as other game reads. It accepts only `limit` (default 20, range 1–50) and an optional `cursor`. The response contains `games` summaries and `nextCursor` (null at the end). Results sort by terminal `updated_at`, then UUID, both descending. Cursors preserve the full UTC microsecond timestamp and UUID; use the returned cursor unchanged. It is a pagination boundary, never authorization. Newer terminal games appear on refresh; following older pages does not shift offsets when new results arrive. The list excludes active/paused games, Sandbox and guest records.

History reads use a bounded summary projection. Each entry includes `players.white` and `players.black`: null for AI seats, or a strict `kind` of `account` (with current `username`), `guest`, `deleted`, or `unassigned` for a waiting room closed without an opponent. No account/guest identifiers or permanent name copies are included. Shared entries require the requesting account's [retained access](../product.md#shared-room-retention).

Use the [shared game routes](#shared-game-routes) to open an authorized replay or export PGN. Only AI games have invocation records. Neither operation requires a controller or a provider credential.

| Route                        | Body                        | Success                 |
| ---------------------------- | --------------------------- | ----------------------- |
| `POST /games/:gameId/delete` | `{ gameId, confirm: true }` | `{ status: "deleted" }` |
| `POST /games/history/clear`  | `{ confirm: true }`         | `{ status: "deleted" }` |

Both routes require a valid account session and completed profile, exact `WEB_ORIGIN`, the observed UUID in `X-Neurochess-Expected-Account` and strict body/query validation. Missing or malformed assertions return `400 INVALID_REQUEST`. Mismatches return `401 UNAUTHORIZED`. An individual path/body UUID mismatch is invalid. Missing, foreign, guest-owned and Sandbox IDs produce the same successful no-op. An owned or joined active/paused game returns `409 INVALID_GAME_STATE`.

Responses contain no counts or private records. Repeating an individual deletion is safe. Each explicit clear takes a new [serialized history boundary](../product.md#private-history-and-deletion). Never automatically retry either write. After removal, subsequent private reads by that account return `404 NOT_FOUND`. The other room participant may retain access.

## Saved credential API

These account-only endpoints use a valid Better Auth cookie, no-store responses and strict shared contracts. Every POST requires the exact `WEB_ORIGIN` and the observed account UUID in `X-Neurochess-Expected-Account`. Missing or malformed assertions return `400 CREDENTIAL_INVALID_REQUEST`. Mismatches return `401 CREDENTIAL_UNAUTHORIZED`. The assertion is optional for listing. Unknown body/query fields are rejected. Guests never gain access, including when both cookies exist. Profile onboarding is not required for key management.

| Route                      | Body                                                    | Success                     |
| -------------------------- | ------------------------------------------------------- | --------------------------- |
| `POST /credentials`        | `{ credentialId, save: true, provider, label, apiKey }` | `201` metadata              |
| `GET /credentials`         | No query fields                                         | `200 { credentials }`       |
| `POST /credentials/revoke` | `{ credentialId }`                                      | `200 { status: "deleted" }` |
| `POST /credentials/clear`  | `{ confirm: true }`                                     | `200 { status: "deleted" }` |

Generate a fresh UUID `credentialId` for each new save. While the row exists, saving that ID again in the same account returns `409 CREDENTIAL_CONFLICT` without overwriting it. The same ID in another account does not conflict or reveal that account's record. References always require the authenticated owner as well as the ID.

If the response is lost, list metadata and reconcile that ID before offering another explicit save. A missing ID cannot rule out a late commit. Reuse the original ID only for an explicit retry of that save until a list or response settles it. Never automatically retry or generate another ID while the outcome is uncertain.

Saves, revokes and clears serialize per account. Revoke and clear delete rows without reserving their IDs, so a later save can insert a new row even under a previously revoked ID. An AI turn already reserved against the previous record reports `provider_auth` on its next dispatch under the [revocation policy](../product.md#saved-credential-use-and-revocation). Repeating revoke or clear succeeds. Absent and foreign revoke IDs are indistinguishable and never delete another account's record.

Distinct IDs may save identical keys or labels. No plaintext fingerprint is stored. Each account can save 100 credentials, with `409 CREDENTIAL_LIMIT_REACHED` beyond that limit. Lists are complete within that bound, newest first with ID as a stable tiebreaker.

Metadata contains only `credentialId`, provider, trimmed label (1–64 characters, no controls), `maskedSuffix`, and `createdAt`. The suffix is the final four ASCII letters/digits/underscore/hyphen only for keys longer than eight characters; otherwise it is `null`. A label containing the submitted key is rejected. Provider keys use the existing 1–4096 visible ASCII boundary (`0x21–0x7E`, excluding spaces and line breaks). Saving does not call a provider or establish key validity. There is no individual read or reveal endpoint. Provider discovery/turn requests accept either `apiKey` or `credentialId` as described [below](#ai-provider-and-game-api).

Without the [encryption pair](../development.md#environment-contract), saves return `503 CREDENTIAL_UNAVAILABLE`. Listing, revoking and clearing remain available. [Revocation](../product.md#saved-credential-use-and-revocation) removes the Arena record only. It cannot revoke the upstream key or erase existing backups. See [credential storage and use](../architecture/identity-and-credentials.md#saved-credential) and [offline key rotation](../credential-rotation.md).

## Shared game routes

The [identity rules](#common-http-conventions) apply according to the stored game mode. These routes serve both AI modes, private human rooms and enabled Sandbox games.

| Endpoint                        | Request                                                                                | Success                                       |
| ------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------- |
| `GET /games/:gameId`            | UUID parameter, no query fields                                                        | `200` current authorized snapshot             |
| `POST /games/:gameId/moves`     | `{ gameId, move, expectedVersion, commandId }`                                         | `200` accepted snapshot                       |
| `POST /games/:gameId/lifecycle` | `{ gameId, action, expectedVersion, commandId }` plus the action-specific fields below | `200` accepted snapshot                       |
| `GET /games/:gameId/replay`     | UUID parameter, no query fields                                                        | `200 { snapshot, initialFen }`, terminal only |
| `GET /games/:gameId/pgn`        | UUID parameter, no query fields                                                        | `200 { gameId, version, pgn }`, terminal only |

- `pause`, `resume` and `abort` accept an optional `controllerId` in the shared schema. AI Resume requires a live controller and no outstanding step. A pending step returns `409 AI_TURN_IN_PROGRESS` and a blocked step returns `409 AI_TURN_RECOVERY_REQUIRED`, preserving the revision and reservation. A normal AI Pause sends its controller ID. A recovery Pause omits it to revoke control. See the [controller contract](#arena-controller-api).
- `resign` requires `losingColor` (`white` or `black`) and rejects `controllerId`. Only the authorized human seat may resign, including off-turn. Enabled Sandbox grants both human seats to the owner.
- Human rooms reject Pause and Resume with `403 FORBIDDEN`. Only the owner may abort. Resignation requires a joined game. See [room permissions](../product.md#room-lifecycle-and-permissions).

Use a new command UUID for each move or lifecycle action and reuse the identical command for retries. The body game ID must match the path. After read authorization, stale/future versions and duplicate accepted IDs (including changed payloads or command kinds) return `409 GAME_CONFLICT` with `currentSnapshot`. A creation blocked by an occupied slot returns that same envelope. Refresh client state from that snapshot. Never automatically apply a stale move or user action to a new version. Versions advance once per accepted command, including the terminal command. Lifecycle commands add no move. A duplicate terminal command still returns a conflict snapshot. A fresh terminal or paused move returns `409 INVALID_GAME_STATE`. Illegal moves return `422`. Malformed requests return `400`.

Missing or expired sessions receive `401`. Inaccessible games receive `404` without a snapshot. Replay and PGN reject unfinished games with `409 INVALID_GAME_STATE`. Reads verify complete accepted history without changing lifecycle.

After a lost acknowledgement, follow the [client reconciliation and retry rules](frontend-integration.md#reconciliation-and-retries) for that operation. The [server command model](../architecture/games.md#game-command-model) defines when a competing or repeated command conflicts.

### Game capabilities

By default `GET /games/:gameId/details` returns strict v1 `{ snapshot, configuration }`. Send `Accept: application/vnd.neurochess.game-details.v2+json, application/json;q=0.9` to request [personal game details](../../packages/contracts/src/game-details.ts). The API responds with that vendor media type and adds `capabilities` alongside the snapshot. A v1 server can return the original response. Creation, discovery, commands, conflicts and room protocol 1 keep their existing shapes.

The flags describe the current viewer's options in that position. Terminal games have all flags off. The server checks every command again. Never send capabilities back with a command.

| Flag               | When true                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `canMove`          | The viewer controls the human seat to move in active play. Offer only `snapshot.legalMoves`.                                               |
| `canPause`         | The owner can pause active play outside rooms or interrupt an outstanding paused AI step.                                                  |
| `canResume`        | The owner can resume a paused non-room game with no outstanding execution, including on a human turn.                                      |
| `canStep`          | The owner can request one paused AI move with no outstanding execution.                                                                    |
| `canRequestAiTurn` | The owner can request the active AI seat's turn with no outstanding execution.                                                             |
| `canAbort`         | The viewer owns the unfinished game. In a room this corresponds to `canClose`, including while waiting.                                    |
| `canResign`        | The viewer controls a human seat, including off-turn or paused. Rooms require joined play. Only the Sandbox owner can select either color. |
| `aiTurnInProgress` | An AI turn or step is reserved and may still finish. A surviving reservation after a crash looks the same.                                 |
| `requiresRecovery` | A blocked AI execution requires a versioned recovery Pause before continuation.                                                            |

An AI reservation can change without advancing the game revision. Both in-flight and blocked reservations disable Resume, Step and another AI dispatch. Neither flag determines whether this tab has a live controller or usable credentials. On re-entry or uncertainty, follow [controller recovery](#arena-controller-api) even if both flags and `canPause` are false. For live rooms, synchronize first and use the latest [room view](#private-room-websocket-protocol).

## Sandbox API

Set `NODE_ENV=development` and `SANDBOX_ENABLED=true` in the local `.env`, apply migrations, and start the API. Production configuration rejects enablement; disabled servers also reject access to already-persisted sandbox games. The [web sandbox](browser.md#sandbox-ui) uses these endpoints unchanged.

| Endpoint                        | Request         | Success                                            |
| ------------------------------- | --------------- | -------------------------------------------------- |
| `POST /sandbox/games`           | `{}`            | `201` standard-position active snapshot, version 0 |
| `GET /sandbox/games/unfinished` | No query fields | `200 { snapshot }`, unfinished Sandbox or `null`   |

Use the [guest bootstrap](#guest-bootstrap) before creating a Sandbox game.

Use the [shared game routes](#shared-game-routes) for moves, controls, replay and export. Creation accepts no FEN, history, owner, seat, mode or privilege fields. Completed and aborted records remain private until guest expiry. A cookie jar contains a bearer credential. Do not print, commit or share its contents.

PowerShell example (with `curl.exe`; retain the temporary jar only while continuing this CLI session):

```powershell
$guestCookieJar = Join-Path ([IO.Path]::GetTempPath()) ("neurochess-" + [guid]::NewGuid() + ".cookies")
$headers = @("-H", "Origin: http://localhost:5173", "-H", "Content-Type: application/json")
curl.exe -sS -c $guestCookieJar @headers --data "{}" http://localhost:3001/guest-session | Out-Null
$game = curl.exe -sS -b $guestCookieJar -c $guestCookieJar @headers --data "{}" http://localhost:3001/sandbox/games | ConvertFrom-Json
$move = @{ gameId = $game.gameId; move = "e2e4"; expectedVersion = $game.version; commandId = [guid]::NewGuid().ToString() } | ConvertTo-Json -Compress
$move | curl.exe -sS -b $guestCookieJar -c $guestCookieJar @headers --data-binary "@-" "http://localhost:3001/games/$($game.gameId)/moves"
curl.exe -sS -b $guestCookieJar -c $guestCookieJar "http://localhost:3001/games/$($game.gameId)"
# When finished with this CLI identity:
Remove-Item -LiteralPath $guestCookieJar
```

## Private room HTTP API

Use [Private rooms](browser.md#arena-entry-data) for browser entry. Both participants use `/games/:gameId` for waiting, play and authorized replay. Reconnection preserves the game lifecycle.

Room routes use the same cookie-derived account precedence and identity expectation headers as AI game routes. Every POST requires the exact `WEB_ORIGIN`; all responses are `no-store` with `no-referrer`. Creation requires a verified account and completed profile. Joining accepts that account or an already-bootstrapped guest; `POST /guest-session` remains a separate explicit user action. Resolution is read-only and needs neither account nor guest bootstrap.

Guest bootstrap establishes only the guest cookie. Protected `/rooms` requests and the WebSocket upgrade return `401` if an invalid account cookie remains, even alongside a valid guest cookie and explicit guest intent. This rejection precedes invitation consumption and slot reservation. Re-establish the intended identity before retrying. A `403 ROOM_ACCOUNT_UNVERIFIED` on a room read or invitation change ends access to the private view.

| Endpoint                          | Request                                                                 | Success (`200`)                           |
| --------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------- |
| `POST /rooms/creation-operation`  | `{}`                                                                    | `{ operationId, expiresAt }`              |
| `POST /rooms`                     | `{ operationId, ownerColor }`                                           | `{ room, invitation }`                    |
| `POST /rooms/invitations/resolve` | `{ invitation }`                                                        | `{ status: "joinable" \| "unavailable" }` |
| `POST /rooms/join`                | `{ invitation, commandId }`                                             | `RoomView`                                |
| `GET /rooms/:gameId`              | UUID, no query fields                                                   | Private `RoomView`                        |
| `POST /rooms/:gameId/invitation`  | `{ gameId, commandId, expectedVersion, action: "replace" \| "revoke" }` | `{ room, invitation }`                    |

Strict request/response schemas live in `packages/contracts/src/room.ts` and are registered as the Fastify route schemas for OpenAPI conversion. No route accepts a starting FEN, claimed participant identity, or raw invitation in its URL. `RoomView` contains the canonical snapshot, waiting/joined admission state, owner color, current player labels, viewer color/ownership, invitation availability and capabilities. It contains no account/session identifiers or invitation digests. Game UUIDs and invitation resolution grant no private access.

Request a new [creation operation](../architecture/rooms.md#shared-room-persistence-and-access) only on an explicit creation action. Use its `operationId` before `expiresAt`. Success creates a paused room. An identical retry returns that room with `invitation: null`. A changed color returns `409 ROOM_OPERATION_CONFLICT`. Unknown, expired, replaced or no-longer-accessible results return `409 ROOM_OPERATION_UNAVAILABLE`, including after physical cleanup.

Invitations are canonical base64url encodings of 32 random bytes. Only issuance returns the raw code: fresh creation or replacement. Recovery reads cannot retrieve it; an owner who lost it explicitly replaces it. Replacement/revocation uses aggregate revisions and accepted command IDs; retries or stale commands return the authorized `GAME_CONFLICT` snapshot without reissuing a secret. Revoke leaves the waiting room's slot reserved. Share only a fragment-carried web link, `/rooms/join#invite=…`, under the [entry policy](../product.md#invitations-and-entry), and submit the code in POST bodies.

Generate a fresh `commandId` UUID for every distinct join. The server records each accepted join ID both [within the game](#shared-game-routes) and [across all rooms](../architecture/rooms.md#shared-room-persistence-and-access), where it must be unique. Reuse the ID only to retry the identical invitation as the same authorized opponent. That retry returns the current view. Reusing a recorded join ID with a different invitation or opponent returns `409 ROOM_UNAVAILABLE`.

Join assigns the opposite color, reserves the joining participant's slot, consumes the invitation and activates White's turn in one transaction. A consumed invitation can no longer resolve as joinable, even when the original join acknowledgement was lost.

| Admission response                                  | Meaning and client action                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `400 INVALID_REQUEST`                               | Correct malformed fields or a noncanonical invitation before submitting again.                                           |
| `401 UNAUTHORIZED`                                  | Re-establish the original identity. A new guest cannot recover another guest's seat.                                     |
| `403 PROFILE_REQUIRED` or `ROOM_ACCOUNT_UNVERIFIED` | Complete onboarding or verify the account before admission. Reopen the invitation after leaving entry.                   |
| `403 FORBIDDEN`                                     | Check the exact allowed Origin.                                                                                          |
| `404 NOT_FOUND`                                     | An identical join retry can find a retained game after the caller removed their access. Do not restore the private view. |
| `409 GAME_CONFLICT`                                 | A fresh create or join conflicts with an occupied unfinished-game slot. Offer the authorized `currentSnapshot` game.     |
| `409 ROOM_SELF_JOIN`                                | The owner cannot occupy both seats.                                                                                      |
| `409 ROOM_UNAVAILABLE`                              | The invitation is unavailable or the retry no longer matches an accessible admission. Do not infer private room details. |
| `429 RATE_LIMITED`                                  | Honor `Retry-After`. Keep any pending command ID for explicit retry. Resolution and join have separate budgets.          |

Use the [shared commands](#shared-game-routes) for moves, self-resignation and owner closure. Join and invitation changes advance the same revision as moves. Rooms reject AI controller, invocation and turn endpoints. `GET /games/unfinished` covers either participant. [Participant retention](../product.md#shared-room-retention) governs terminal access.

### Private room WebSocket protocol

Open `GET /rooms/realtime` as a WebSocket upgrade with existing HttpOnly cookies and the exact `WEB_ORIGIN`. Omit query parameters and subprotocols. The API can reject the handshake before upgrading.

| HTTP status | Handshake rejection                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| 400         | Query parameters or a `Sec-WebSocket-Protocol` header were supplied.                                      |
| 401         | Missing, invalid or expired identity, including an invalid account cookie alongside a valid guest cookie. |
| 403         | Missing or mismatched Origin, incomplete account profile or unverified account.                           |
| 404         | Ordinary HTTP request without a WebSocket upgrade.                                                        |
| 429         | Request rate or connection capacity limit reached. The response includes `Retry-After`.                   |
| 503         | Unexpected failure while resolving or authorizing the identity.                                           |

A stalled handshake can time out without an HTTP response. Browser WebSockets cannot inspect rejected upgrade responses. Follow the [browser reconnection policy](../architecture/rooms.md#browser-room-reconnection).

After upgrade, send one text subscription. Replace the example UUID with the authorized room game ID. An account uses its observed account UUID instead of `guest`.

```json
{
  "protocol": 1,
  "type": "subscribe",
  "gameId": "22222222-2222-4222-8222-222222222222",
  "expectedIdentity": "guest"
}
```

The expectation only rejects identity mismatches. Cookie authority, account precedence, completed/verified account profiles, and participant/retained access still apply. Invalid account cookies cannot fall back to a guest. The connection stays bound to its original session; it never bootstraps an identity or accepts moves/lifecycle commands.

`packages/contracts/src/room-realtime.ts` defines strict protocol-v1 messages. `snapshot` and `update` each carry a full, validated `room: RoomView`, including that recipient's capabilities. Use `room.snapshot.version` as the canonical aggregate revision, not the number of moves. Pending notifications coalesce into current full views; duplicate views are suppressed. Terminal player anonymization can change the projection without changing the game revision. Safe failures contain only `error` with `INVALID_MESSAGE`/`UNAVAILABLE`, or `access_lost`, followed by closure.

The single API process installs the subscription before reading its baseline, buffers a pending invalidation during reads, and publishes notifications only after command/deletion commits. Every 15 seconds, each connection checks its exact session and room access together with the revision, lifecycle, invitation availability, viewer and current player labels in one fresh SQL statement. An unchanged view skips move replay. New subscriptions and changed views require a full restoration and a fresh access check before delivery.

Periodic reconciliation sends a changed view as a `snapshot` followed by a revision signal. Unchanged views still produce the signal. For example, a server confirming version 3 sends

```json
{
  "protocol": 1,
  "type": "revision",
  "gameId": "22222222-2222-4222-8222-222222222222",
  "version": 3
}
```

This recovers missed publications and fences idle sessions and access. Fence frames from prior connections, accept full views monotonically and compare the signal with the accepted snapshot version. A mismatch requires a fresh authenticated subscription. No event log or socket state survives restart.

After its first snapshot, a connection receives `{ protocol: 1, type: "presence", gameId, sequence, online: { white, black } }`. Presence counts all synchronized connections for each seat; only the last departing tab marks that player offline. `sequence` increases on each changed presence frame within that connection and starts at one on reconnect; it is independent of the game revision. Vacant/disconnected seats are offline. Presence never pauses, aborts, or forfeits a game, releases its slot, renews a guest, or changes seat ownership. Clients must fence frames from previous connections and synchronize before interaction.

Follow the [server limits](../operations.md#request-and-socket-limits) for subscriptions, buffering and heartbeat deadlines. Browsers answer transport pings automatically. Slow connections close with `1013` and recover through a new subscription. Invalid subscriptions and lost access close with `1008`, and unexpected synchronization failures close with `1011`. Application shutdown disposes connections, subscriptions, presence and timers. Players have no gameplay deadline to return. HTTP commands remain authoritative.

See [room acceptance](testing.md#running-acceptance) for protocol, authorization, restart and reconnection coverage.

## AI provider and game API

Use the [common identity and transport rules](#common-http-conventions) with a profile-complete account or explicitly bootstrapped guest. Submit keys only in discovery and turn bodies on these routes. Account and guest games remain separate. An account's [unfinished-game limit](../product.md#game-lifecycle) spans all devices.

`GET /games/unfinished` returns `{ game: null }` for an empty slot or `{ game: { snapshot, configuration } }` for an active or paused game. [Sandbox discovery](#sandbox-api) uses its own endpoint. `GET /games/:gameId/details` also covers terminal games and authorized Sandbox reads and supports [game capabilities](#game-capabilities).

Check for `configuration: null` before reading `configuration.mode`. Legacy records and Sandbox games have no mode. Show appropriate mode guidance and skip AI and room recovery. A null configuration alone grants no Sandbox authority. For configured games, open terminal snapshots in replay and recover unfinished games by mode.

- `human_vs_human` uses the [room view and subscription](#private-room-http-api) without Pause or a controller.
- `ai_vs_ai` and `ai_vs_human` use the [controller procedure](#arena-controller-api).

| Endpoint                         | Request                                                                                                                       | Success                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `POST /providers/models`         | `{ provider, apiKey }` or `{ provider, credentialId }`                                                                        | `200 { ok: true, models }` or `{ ok: false, error }`                  |
| `POST /games`                    | Strict `{ mode, seats: { white, black } }` AI configuration, no keys                                                          | `201 { snapshot, configuration }`                                     |
| `GET /games/unfinished`          | No query fields                                                                                                               | `200 { game }`, private details or `null`                             |
| `GET /games/:gameId/details`     | UUID, no query fields                                                                                                         | `200 { snapshot, configuration }`, opt-in `capabilities`              |
| `GET /games/:gameId/invocations` | UUID, no query fields                                                                                                         | `200 { gameId, version, turns }` or [unchanged](#polling-invocations) |
| `POST /games/:gameId/ai-turn`    | `{ gameId, expectedVersion, commandId, controllerId, step?, apiKey }` or the same body with `credentialId` replacing `apiKey` | `200` authoritative snapshot, including provider-error pauses         |

Use the [shared game routes](#shared-game-routes) for snapshot, human moves, lifecycle, replay and PGN. The server takes the provider, model and settings from the saved AI seat. Ownership alone cannot authorize a human move on an AI seat.

Discovery and turn requests require exactly one `apiKey` or `credentialId`. Both, neither, malformed references or extra fields return `400`. Guests cannot resolve saved credentials. References must match the authenticated owner and provider. Missing, revoked, foreign, undecryptable and rejected credentials return the same `provider_auth` discovery error or a paused turn snapshot with failure telemetry. Explicit continuation may supply a new credential. See [dispatch and revocation](../product.md#saved-credential-use-and-revocation). Empty catalogs are successful discovery results.

`409` AI errors include `AI_TURN_IN_PROGRESS`, `AI_TURN_RECOVERY_REQUIRED`, `AI_TURN_CANCELLED`, and `AI_ADAPTER_UNAVAILABLE`. `422 AI_PARAMETERS_INVALID` means the game was paused because an advertised range or enumeration no longer accepts the saved settings; no inference attempt was dispatched. AI-specific errors contain only `code` and `requestId`. Shared game errors retain their existing envelopes. Missing or ambiguous credential sources fail strict body validation before dispatch. Reads never pause or resume a game.

See the [AI turn transport policy](../architecture/games.md#ai-turns) for cancellation, deadlines, and uncertain outcomes, and the [provider boundary](../architecture/providers.md#ai-provider-boundary) for capability filtering.

### Start recovery

Only an acknowledged `201` from `POST /games` authorizes the setup handoff with the tab's keys. Start has no operation receipt. The [public game slot](../product.md#game-lifecycle) serializes competing Starts for one identity, including across tabs. The winner gets the new game and the other request gets `409 GAME_CONFLICT` with the occupied snapshot while that slot remains taken. Once the game ends, a fresh Start can create another game.

After a lost or unreadable reply, never automatically resend Start. Check `GET /games/unfinished` with the same identity. An empty read describes that database snapshot only. The transaction may still commit later. Keep the uncertainty visible and offer another check or an explicit new Start. Stop on access loss.

Show the returned game reference, mode and configured seats before offering **Return to game**. Use the same read to obtain configuration after a conflict. If that read fails transiently, the conflict snapshot still identifies the game. Another tab may have created it even if all settings match. Discard setup credentials and require [recovery by mode](../product.md#recovery-by-mode) on explicit return. Discovery alone never claims control, pauses play or calls a provider.

### Invocation timing

`GET /games/:gameId/invocations` defaults to strict v1 JSON. Send `Accept: application/vnd.neurochess.invocations.v2+json, application/json;q=0.9` to opt into the timing projection with a v1 fallback. The updated API returns the vendor media type and adds `timing` to each attempt. Older servers can return v1 to the same read. Both responses use the same authorization, revision and pause header.

Use the [shared reader](../../packages/contracts/src/invocation.ts). Missing or null `timing` leaves the new measurements unknown. Otherwise read `{ catalogMs, inferenceMs, turnElapsedMs }` according to the [measurement and cost rules](../architecture/providers.md#telemetry-and-cost). Never substitute `durationMs` for inference latency. Match a move by `acceptedMovePly` and use only its `accepted` attempt for the compact measurements. Include all attempts on that logical turn for estimated move cost.

### Polling invocations

The [timing projection](#invocation-timing) also exposes `X-Neurochess-Invocation-Revision`, an opaque 64-character lowercase hexadecimal value. It covers the game revision, logical turns and attempt outcomes. An in-flight or interrupted attempt can change even at the same game version.

While retaining that exact report, send its revision in the same request header with the v2 Accept value. The server reauthorizes every request. A match returns `200 { gameId, version, unchanged: true }` with the same revision header. Reuse the report only for that game and version. Otherwise replace the entire report with the returned turns, including all earlier attempts. Omit the header to recover after a gap or request a full refresh. Older servers and v1 reads always return complete reports. Invalid revision headers return `400 INVALID_REQUEST`.

### Pause reason

For a paused game, `GET /games/:gameId/invocations` returns the CORS-exposed `X-Neurochess-Pause-Reason` header alongside the unchanged JSON body. Apply the [validated value](../../packages/contracts/src/invocation.ts) only to a paused snapshot matching both `gameId` and `version` in that response. Discard it when the revision changes. Active and terminal games omit the header. On an older server or a missing header, treat the cause of a paused game as unknown.

| Value                   | Meaning                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manual`                | Explicit Pause with the AI controller ID, or a Sandbox pause.                                                                                     |
| `step`                  | A requested single move completed and left the game paused.                                                                                       |
| `provider_error`        | Provider or dispatch failure. Only here may the latest failed attempt on the current ply explain the pause.                                       |
| `invalid_parameters`    | Settings failed validation before inference. Equivalent to the committed pause behind `422 AI_PARAMETERS_INVALID`, even if the response was lost. |
| `controller_expired`    | The server paused the game after losing controller presence.                                                                                      |
| `recovery`              | A controller-free pause recovered an active game without pending work. Recovery of a paused game preserves the existing cause.                    |
| `execution_interrupted` | Recovery fenced outstanding work or cancellation stopped an invalid-output retry. Never automatically redispatch.                                 |
| `unknown`               | No recorded cause for this revision. Do not infer one from previous attempts.                                                                     |

### Arena controller API

`POST /games/:gameId/controller` requires the owner's cookie and exact Origin. The body game UUID must match the path. Claims and heartbeats carry no provider keys and return `200` with the authorized snapshot by default. Neither advances the revision.

| Action    | Request                                                        | When to use it                                                                                              |
| --------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Acquire   | `{ gameId, controllerId, action: "acquire", expectedVersion }` | On creation, claim the unexpired initial lease. After recovery, claim a new lease on explicit continuation. |
| Heartbeat | `{ gameId, controllerId, action: "heartbeat" }`                | Renew a live matching lease, including during inference and an intentional pause.                           |

On heartbeat only, send `X-Neurochess-Heartbeat-Version` with the current snapshot's nonnegative safe integer version in decimal, without leading zeros. A successful renewal at that revision returns `200 { gameId, version, state }`. Retain the snapshot only when all three fields match. A changed revision or older server returns the full snapshot in that same response. Invalid headers or use on Acquire return `400 INVALID_REQUEST`. Never retry the write to negotiate a format. A heartbeat cannot acknowledge a pending command.

`409 AI_CONTROLLER_BUSY` identifies another live controller. `409 AI_CONTROLLER_LOST` requires recovery. For an unfinished AI game, read authorized details, then send a versioned Pause **without** `controllerId`. This advances the revision and revokes prior control even when already paused. An authorized read alone cannot fence an uncertain step. Re-enter missing credentials or explicitly choose saved ones. Acquire control before Resume or Next move.

A session change or loss of control ends dispatch. Check [presence and recovery](../architecture/games.md#ai-controller-presence-and-recovery) for timing and the [browser flow](browser.md#arena-entry-data) for navigation and wrong-mode links.

### AI lifecycle walkthrough

The [request examples](../examples/ai-lifecycle.json) contain complete schema-validated bodies. Their UUIDs are illustrative: replace `gameId` with the created game's ID, `credentialId` with an explicitly selected saved credential, and controller/command IDs with fresh UUIDs. Replace `discovered-model-id` with the selected `models[].id` from successful discovery. It is a placeholder, not a supported-model claim. Send the current accepted `snapshot.version` in each new command; the fixed revisions below illustrate one successful sequence, not values to replay against arbitrary games. Keep the path and body game IDs identical.

1. **Resolve identity and credentials.** For the account example, sign in, read `GET /api/auth/get-session`, complete profile onboarding and set both [identity headers](#common-http-conventions) from that observed identity. Select an existing account-owned credential for the chosen provider through `GET /credentials`; merely listing keys never selects one. A guest instead explicitly sends the `bootstrapGuest` body (`{}`) to `POST /guest-session`, waits for the cookie, and uses a page-memory `apiKey` in place of `credentialId` in discovery/turn bodies. Never supply both credential fields. Do not bootstrap again on ordinary reads.
2. **Discover each AI seat's models.** Send `discoverModels` to `POST /providers/models` with the selected credential. Require `ok: true`, choose a returned model whose `models[].capabilities.moveGeneration` is not `unsupported`, and enable optional parameters only through `models[].capabilities.parameters` when supported. `{}` is a valid required `parameters` object and leaves optional settings unspecified. For different providers or credentials, discover independently per seat. Empty catalogs or `ok: false` do not authorize a guessed model selection.
3. **Create the game.** Send `createAiGame` to `POST /games` after substituting the discovered model IDs. Keep credentials out of the configuration. Success is `201 { snapshot, configuration }`, initially active at revision 0 in the standard position. Save the returned game ID in page memory. A lost creation acknowledgement requires an explicit `GET /games/unfinished` before another creation attempt; an empty read alone cannot disprove a late commit.
4. **Acquire the controller and maintain presence.** Immediately send `acquireController` to `POST /games/:gameId/controller`, using revision 0 and a fresh page-memory controller UUID. Send `heartbeat` to the same endpoint on the [controller schedule](../architecture/games.md#ai-controller-presence-and-recovery), including during inference and an intentional pause. Claims and heartbeats do not advance the revision. If the initial lease expires or any heartbeat reports lost authority, stop dispatch and use explicit recovery below. Do not automatically take over another live controller.
5. **Request one AI move.** Send `activeTurn` to `POST /games/:gameId/ai-turn` with the current revision, a fresh command UUID, the live controller UUID and the credential for `configuration.seats[snapshot.turn]`. Await the authoritative response before another turn. A successful first move returns active revision 1; provider failures may instead return a paused snapshot, and the invalid-output policy may complete the game. Inspect state, not just HTTP `200`. A turn contains no model ID or selected move: the API uses persisted seat configuration and validates the provider's choice against legal moves.
6. **Pause explicitly.** For the successful revision-1 example, send `pause` to `POST /games/:gameId/lifecycle`. It returns paused revision 2 without adding a move. Keep the matching controller's heartbeat running while offering continuation. From this paused state, choose one branch below; these are alternatives, not consecutive commands.

| Intent from paused revision 2                         | Example body and endpoint                                           | Accepted result                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Resume continuous play                                | `resume` → `POST /games/:gameId/lifecycle`                          | Active revision 3. A later AI turn uses revision 3 and a fresh command UUID. Resume alone performs no inference.                                       |
| Advance one AI move                                   | `pausedStep` → `POST /games/:gameId/ai-turn`                        | Paused revision 3, or a terminal result. `step: true` requires an AI side to move and a live controller; no intermediate active revision is persisted. |
| Recover after refresh, uncertainty or controller loss | Read details, then `recoverPause` → `POST /games/:gameId/lifecycle` | Paused revision 3. Omitting `controllerId` revokes the old controller and fences unfinished work, even if the game was already paused.                 |

For the recovery branch, discard the old controller lifetime and re-enter session-only keys or explicitly select saved credentials. Once the recovery pause is acknowledged and the user explicitly chooses to continue, send `acquireRecoveredController` with a new controller UUID and revision 3. Restart heartbeats with that new UUID. Only explicit continuation sends `resumeRecoveredGame`, producing active revision 4, or a `step: true` turn using the accepted paused revision. Reads never substitute for the recovery pause. If another command advanced the game, reconcile its authorized `GAME_CONFLICT.currentSnapshot` before deciding on a fresh recovery command.

To end the recovery/resume example, obtain explicit Stop confirmation and send `abort` at revision 4. The returned aborted revision 5 is terminal; stop heartbeats and read `/games/:gameId/replay` or `/games/:gameId/pgn` for private replay/export. Natural completion uses those same terminal reads without an abort. Cancel outstanding requests and clear page-memory keys on departure or access loss.

For AI versus human, `createAiHumanGame` shows the alternative creation shape. Its White human seat must first send a move from the accepted snapshot's `legalMoves` through `/games/:gameId/moves`, using a new command UUID and current revision. Request AI inference only when the authoritative side to move is an AI seat. Human resignation uses the lifecycle contract with that human's `losingColor`; AI seats cannot resign.

On an uncertain turn response, stop inference and heartbeats, retain the original command identity, fetch authorized state, and perform explicit versioned recovery before any new provider dispatch. A same-version read does not prove that the first request cannot still commit. Do not generate a new AI command merely to retry a transport failure. A known provider-error pause instead permits explicit continuation with a new versioned command and, when needed, a replacement credential. The server owns [automatic invalid-output retries](../product.md#failure-policy). Clients must not add their own retry loop.

## Private analysis API

Use the [common HTTP conventions](#common-http-conventions), including application `429` handling. An analysis upload failure retains unsaved samples for explicit Retry.

`GET /games/:gameId/analysis` and `POST /games/:gameId/analysis` use the current profile-complete account session and the existing expected-account/identity headers. Writes require the exact web Origin. Responses are private `no-store`; guests and Sandbox cannot persist analysis. Each account reads only its own samples, including in shared rooms. The [analysis contract](../architecture/analysis.md#private-persistence-and-replacement) owns authorization, score limits, replacement and deletion semantics.

- GET accepts `limit` (1–128, default 128) and an optional returned `cursor`. It returns `{ gameId, samples, nextCursor }` in ascending ply order. Cursors are bound to the requesting account and game; every page rechecks access.
- POST accepts `{ samples }` with 1–32 distinct plies within the [body limit](#request-body-limits) and a 1 KiB limit per scalar sample. Each sample contains `ply`, `fen`, `historyDigest`, `profileId`, `depth`, `durationMs`, and `score`: either `{ kind: "cp", value }` or `{ kind: "mate", winner, moves }`, relative to White. The API verifies the FEN/digest against canonical accepted history, including ply 0. No current game version is required.
- POST returns `{ gameId, samples }` containing the retained rows with server `recordedAt` timestamps, so duplicate or losing writes converge. GET returns those same sample fields. These are untrusted client evaluations; reads perform no engine/provider work and writes change no canonical game or execution state.
- Only the registered current profile accepts uploads. Noncurrent or unknown profile IDs return HTTP 409 with `{ code: "profile_obsolete", currentProfileId, requestId }`. Reload to compute the current profile; do not loop retries. Older registered profiles remain readable until a replacement commits. Other failures use the existing game error envelope.

Review the [engine profile](../architecture/analysis.md#engine-and-analysis-profile) and [migration compatibility](migrations.md) before changing analysis persistence or wire limits.

## Logging and errors

### Failure handling

Use the [route and status tables](../../packages/contracts/src/http-errors.ts) for each method and path. `httpRouteErrors` lists route-specific JSON codes and `httpErrorStatus` maps each code to its status. `matchesHttpError` also accepts two failures before route admission on every path. A malformed trusted-proxy address returns `400 INVALID_REQUEST` and an application limit returns `429 RATE_LIMITED`. Both use the [shared error envelopes](../../packages/contracts/src/system.ts). A failed CORS preflight can prevent the browser from receiving an HTTP response for the requested operation.

The reader preserves the auth bridge's 4xx/5xx fallbacks and 400 or 401 for invalid tokens. It also accepts a 503 OAuth start failure and a 404 on deletion for compatibility. Deleting an absent game still succeeds. OAuth callback redirects, [WebSocket upgrades and frames](#private-room-websocket-protocol), probe statuses and private monitoring responses have their own formats.

| Outcome                                                   | Client behavior                                                                                                                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Network failure, timeout, cancellation or malformed reply | No confirmed outcome. Reconcile a write by reading authorized state. Never automatically repeat inference.                                                                                                    |
| Validated HTTP rejection                                  | Read `code` and `requestId`. Use localized copy by code. Discard server `message` and unrecognized identifiers. AI-specific errors and `profile_obsolete` omit `message`.                                     |
| 409                                                       | Only `GAME_CONFLICT` includes `currentSnapshot`. Validate the game ID for targeted commands. Other codes carry no snapshot. `profile_obsolete` supplies `currentProfileId`.                                   |
| 429 on any route                                          | `RATE_LIMITED` or the auth bridge's `AUTH_RATE_LIMITED`. Honor `Retry-After` even with an unreadable body. The browser accepts 1–3600 whole seconds and otherwise waits 60. Retry writes only on user action. |
| Provider failure                                          | Discovery returns a typed failure with HTTP 200. A failed turn normally returns a paused snapshot with HTTP 200. Read the private attempt separately. Provider quota never sets an application cooldown.      |
| 422                                                       | `ILLEGAL_MOVE` leaves the position unchanged. `AI_PARAMETERS_INVALID` commits a pause before rejection. Read the new revision before continuing.                                                              |

### Diagnostics

The router rejects malformed URL encoding with HTTP 400 and oversized path parameters with HTTP 414. Both responses use the system error envelope with `REQUEST_REJECTED`, omit the raw URL and carry the same security headers as routed responses.

Automatic API request logs are disabled. Structured diagnostics use fixed events and process-local request IDs; the logger redacts private fields/game paths, strips URL credentials/queries and masks unknown auth paths that may contain protocol tokens. Raw exceptions retain only allowlisted diagnostic names/codes; all other values use a generic fallback. Better Auth's console logger and telemetry are disabled; auth errors emit fixed application diagnostics without raw library errors. The [operational monitoring contract](../operations.md#operational-monitoring) defines bounded counters, private scraping, dashboards, alerting and retention separately from private game telemetry.

Idle PostgreSQL pool errors write a fixed, credential-free diagnostic to stderr without terminating the API. The pool remains available for new connections, and `/ready` checks current database availability on every request, returning `503` when its query fails. Pool acquisition/connections and readiness queries each have a five-second deadline. The [operations runbook](../operations.md) defines the container shutdown, network and rollout boundaries.

System errors retain `code`, `message`, and `requestId`. Structured game errors use the same envelope with enumerated codes; only `GAME_CONFLICT` additionally requires an already-authorized `currentSnapshot`. Messages come from the API's English error catalog, never domain/engine exceptions. Domain failures expose codes and, for an invalid history entry, its one-based ply only. No error accepts arbitrary details or raw exception payloads. Guest/game responses are `no-store`, and the raw guest token appears only in its cookie. Corrupted persisted history or projections yield a safe `500` and leave game data unchanged. Add logging and error tests whenever a new boundary accepts credentials or provider payloads.
