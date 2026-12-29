# HTTP and WebSocket API reference

Use [OpenAPI](#private-openapi-document) for fields, headers, responses and status codes. This guide explains authorization, state changes and recovery. For calls through `@neurochess/client`, follow [frontend integration](frontend-integration.md).

- **Start here.** [Identity and limits](#common-http-conventions) · [Guest bootstrap](#guest-bootstrap) · [Failures](#failure-handling)
- **Games.** [Reads and commands](#shared-game-routes) · [AI operations](#ai-provider-and-game-api) · [Walkthrough](#ai-lifecycle-walkthrough) · [Controller](#arena-controller-api) · [Telemetry](#polling-invocations) · [Analysis](#private-analysis-api)
- **Rooms.** [Create and join](#private-room-http-api) · [WebSocket protocol](#private-room-websocket-protocol)
- **Accounts.** [Sessions](#account-sessions) · [Email](#emailpassword-api) · [OAuth](#google-and-github-oauth) · [Profile](#profile-api) · [Keys](#saved-credential-api) · [History](#private-game-history) · [Deletion](#account-deletion)
- **Development.** [Diagnostics](#diagnostics) · [Compatibility and rollout](#compatibility-and-rollout)

## Private OpenAPI document

From the repository root, generate `dist/openapi.json` and inspect an operation. For example, list the possible conflicts for a lifecycle command.

```sh
npm run api:spec
node -p "require('./dist/openapi.json').paths['/games/{gameId}/lifecycle'].post.responses['409'].description"
```

For production HTTP calls, look up the route under `paths`. Replace `:gameId` with `{gameId}` and use the lowercase method. Check `parameters`, `requestBody`, `security` and `responses`. Follow local `$ref` links into `components.schemas`. The [shared validators](../../packages/contracts/src/index.ts) enforce cross-field rules such as mutually exclusive callback inputs and legal combinations of game state and result.

The [OpenAPI 3.1 generator](../../apps/api/openapi/document.ts) uses registered schemas and the [auth allowlist](../../apps/api/src/auth/operations.ts) with all optional auth methods enabled. The [operation table](../../apps/api/openapi/operations.ts) maps routes to stable operation IDs.

[WebSocket](#private-room-websocket-protocol), [probes](runtime.md#health-checks) and [monitoring](runtime.md#private-metrics) have separate contracts. The API serves no spec or Swagger UI. Keep the generated JSON out of Git and follow [OpenAPI verification](testing.md#openapi-verification) when changing routes.

## Common HTTP conventions

Use HTTPS for real credentials. Reserve HTTP on `localhost` for [local fixtures](../development.md#environment-contract). Send JSON POSTs with `Content-Type: application/json` and an `Origin` exactly matching `WEB_ORIGIN`, including from CLI clients. POSTs take no query fields. Reject unknown fields.

Use `credentials: "include"` in browsers and apply every `Set-Cookie` in headless clients, including session renewals and cookie expirations.

Cookies establish identity. Headers check that the session still matches the user's decision. Neither header grants access or creates a session.

| Header                          | Account                         | Guest                                   |
| ------------------------------- | ------------------------------- | --------------------------------------- |
| `X-Neurochess-Identity`         | `account` blocks guest fallback | `guest` cannot override a valid account |
| `X-Neurochess-Expected-Account` | Observed account UUID           | `guest`                                 |

The web client sends both headers on protected game, room, provider and analysis requests. It also sends the account UUID on profile, sign-out, account deletion and saved-key requests.

| Expected-account assertion | Routes                                                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Account UUID required      | Account deletion, saved-key writes, game history deletion and clearing                                                                        |
| Checked when supplied      | Other game routes, analysis, protected room HTTP routes, provider discovery, profile, saved-key listing and sign-out                          |
| Special rules              | [Guest bootstrap](#guest-bootstrap) accepts omission or `guest`                                                                               |
| Ignored                    | [Session observation](#account-sessions), other auth routes except sign-out and deletion, anonymous invitation resolution, probes and metrics |

On routes that check the assertion, a malformed value or missing required UUID returns 400. A mismatch returns 401. Account-only operations and sign-out cannot match `guest`. WebSocket upgrades use cookies and the [subscription expectation](#private-room-websocket-protocol).

- A valid account takes precedence. With an invalid account cookie, the [public identity resolver](../../apps/api/src/identity/http.ts) permits fallback only with explicit `X-Neurochess-Identity: guest` and a valid guest session.
- Protected [`/rooms` HTTP routes](#private-room-http-api) and [room WebSocket upgrades](#private-room-websocket-protocol) reject an invalid account cookie even with explicit guest intent. Invitation resolution is anonymous.
- Responses use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Keep secrets and private state in [page memory](../architecture/browser.md#private-data). Apply [rate limits](runtime.md#request-and-socket-limits) and [failure handling](#failure-handling) across routes.

### Request body limits

These POST limits apply in addition to schema constraints and the [global request limit](runtime.md#request-and-socket-limits).

| Maximum JSON body | Routes                                                                   |
| ----------------- | ------------------------------------------------------------------------ |
| 1 KiB             | Credential revoke/clear, game deletion, history clear and all room POSTs |
| 4 KiB             | Profile and onboarding                                                   |
| 16 KiB            | Auth bridge including deletion, credential save                          |
| 64 KiB            | Private analysis upload                                                  |

### Guest bootstrap

`POST /guest-session` takes `{}`. Serialize it on explicit user action and wait for the cookie. It reuses a valid guest. Only bootstrap may replace an expired guest, and a replacement cannot reclaim a game or seat.

For bootstrap, omit `X-Neurochess-Expected-Account` or send `guest`. Sending `guest` while signed in, or supplying an account UUID, returns 401. A malformed value returns 400.

Never bootstrap on a read. See [first guest entry](../architecture/browser.md#first-guest-entry) and [guest renewal and precedence](../architecture/identity-and-credentials.md#guest-sessions-and-identity-precedence).

## Shared game routes

Shared reads and commands under `/games/:gameId` use the [public identity resolver](#common-http-conventions) for all modes, including `human_vs_human`. [History deletion](#private-game-history) and [analysis persistence](#private-analysis-api) remain account-only.

The stored mode and [viewer access](../architecture/games.md#game-command-model) determine which actions are available. Missing sessions return 401. Inaccessible games return 404 without a position. Reads never advance play or acquire control.

| Read                         | When to use it                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /games/unfinished`      | Find an unfinished game the caller owns or joined. An empty slot returns `game: null`. A match supplies snapshot and configuration only. |
| `GET /games/:gameId`         | Read the current authorized snapshot.                                                                                                    |
| `GET /games/:gameId/details` | Read the snapshot, configuration and viewer [capabilities](#game-capabilities).                                                          |
| `GET /games/:gameId/replay`  | Open the initial position and accepted history for a completed or aborted game.                                                          |
| `GET /games/:gameId/pgn`     | Export canonical PGN for the same game and revision.                                                                                     |

Replay and PGN reject unfinished games with `INVALID_GAME_STATE`. Neither requires a provider key or controller. For an unfinished game follow [recovery by mode](../product.md#recovery-by-mode).

### Commands

Match body and path game IDs. Use the accepted [game version](#compatibility-and-rollout) and a fresh command UUID per decision. After authorization a version mismatch or reuse of an accepted command ID returns `GAME_CONFLICT` with the current snapshot, even for a different command kind or after completion. Follow [retry rules](frontend-integration.md#game-commands) on a lost acknowledgement.

- `POST /games/:gameId/moves` accepts only a legal UCI move for the viewer's active human seat. Distinguish malformed UCI (400), a fresh move while paused or terminal (409) and an illegal move (422).
- `POST /games/:gameId/lifecycle` changes state without adding a move. The [shared schema](../../packages/contracts/src/game.ts) covers several modes. Apply these additional restrictions.

| Action   | Authorization and effects                                                                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pause`  | Supply the live [controller](#arena-controller-api) to pause active play or interrupt a pending Step. Omit `controllerId` for recovery. Rooms reject Pause and Resume. |
| `resume` | AI games require live control and no pending or blocked Step. Resume itself performs no inference.                                                                     |
| `abort`  | Owner only, including a waiting room or after AI control loss. Omit `controllerId`.                                                                                    |
| `resign` | Supply the viewer's own `losingColor` without `controllerId`. Allowed off-turn. Rooms require joined play.                                                             |

### Game capabilities

[Details](../../packages/contracts/src/game-details.ts) describe the current viewer. Creation and command replies omit these flags. Never send them back. The server checks permissions again. Terminal games have all flags off. For live rooms use [synchronized room permissions](#private-room-websocket-protocol).

| Flag               | Meaning                                                                            |
| ------------------ | ---------------------------------------------------------------------------------- |
| `canMove`          | The viewer controls the active human turn. Offer only `snapshot.legalMoves`.       |
| `canPause`         | Pause active play outside a room or interrupt a pending Step.                      |
| `canResume`        | Resume a paused non-room game on either turn.                                      |
| `canStep`          | Request [one paused AI turn](../product.md#game-lifecycle).                        |
| `canRequestAiTurn` | The active AI seat can take a turn.                                                |
| `canAbort`         | Owner may stop play or close a room (`canClose`), including while waiting.         |
| `canResign`        | Human may resign their own color under the [mode rules](../product.md#game-modes). |
| `aiTurnInProgress` | A reservation may still complete or may have survived a crash.                     |
| `requiresRecovery` | Blocked execution requires a versioned recovery Pause.                             |

Either reservation flag blocks Resume, Step and another AI turn. Reservations can change at the same version. Flags alone establish neither live control nor key readiness. On AI re-entry or uncertainty [recover explicitly](#arena-controller-api) even if both flags and `canPause` are false.

## AI provider and game API

Use a guest session or an onboarded account. Discovery and AI turns (including Step) require exactly one [credential source](../../packages/contracts/src/ai-http.ts).

- `apiKey` contains 1–4,096 non-space printable ASCII characters (0x21–0x7E).
- The [saved pair](#saved-credential-api) contains both `credentialId` and `credentialGeneration` UUIDs for the selected account and provider.

Missing, mixed, incomplete or malformed sources return 400 before dispatch. Keep credentials out of game configuration.

| Operation                     | What to check                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /providers/models`      | Inspect `ok` even on HTTP 200. An empty catalog is a success. Use returned IDs and [supported parameters](../architecture/providers.md#ai-provider-boundary).                                                |
| `POST /games`                 | Create either AI mode with the chosen seats. A [confirmed Start](#start-recovery) puts White to move at the standard position, version 0. Keep the accepted configuration and claim control immediately.     |
| `POST /games/:gameId/ai-turn` | Supply the live controller and moving seat's credential. The server uses the saved provider, model and parameters. Inspect the snapshot even on 200. A [pause](#pause-reason) or technical loss is possible. |

For an otherwise authorized request, `provider_auth` covers a missing, stale, foreign or unreadable saved record or a key rejected by the provider. Discovery returns 200 with `ok: false`. A turn pauses with telemetry. The [typed client](../../packages/client/src/games.ts) rejects guest use of a saved pair locally (`local`, `UNAUTHORIZED`). A raw guest request with a well-formed pair follows the unavailable-record path. After a confirmed pause the user can [change credentials and continue](../product.md#saved-credential-use-and-revocation).

The API returns `409 AI_TURN_CANCELLED` for a cancellation detected [before reservation](../../apps/api/src/games/ai-turn-reservation.ts) or `409 AI_ADAPTER_UNAVAILABLE` for a missing or mismatched adapter. A validated response with either code confirms this request started no discovery or inference and committed no pause. Follow [command recovery](frontend-integration.md#game-commands).

`422 AI_PARAMETERS_INVALID` commits a pause **before inference**. Re-read the revision. Changing saved settings requires a new game. If a turn or Step response is lost, **never resend the inference**. Use [Synchronize and pause](frontend-integration.md#lost-ai-turn-response). See [execution and cancellation](../architecture/games.md#ai-turns) for outcomes and deadlines.

### Start recovery

Only an acknowledged 201 permits the [setup handoff](../architecture/browser.md#start-handoff). Creation has no command receipt. Competing Starts share one [unfinished-game slot](../product.md#game-lifecycle) across tabs and devices.

After a lost reply or `GAME_CONFLICT`, [check the slot](frontend-integration.md#game-commands) for configuration. A conflict snapshot identifies the occupying game even if discovery fails. Matching settings do not prove which Start won. An empty read cannot rule out a late commit. Never automatically repeat creation.

### Arena controller API

`POST /games/:gameId/controller` requires the AI game's owner. Match the path ID. Neither operation carries keys or advances the game version.

Send a page-memory controller UUID. Acquire requires the current `expectedVersion` and returns a full snapshot. Heartbeat sends the latest accepted `knownVersion` on the [controller schedule](../architecture/games.md#ai-controller-presence-and-recovery), including during inference, human turns and ordinary Pause. A matching revision returns a short acknowledgement. Verify game ID, version and state before keeping the snapshot. A different revision returns a full snapshot. Renewal never acknowledges a command.

| Operation    | Lease and game state                         | Result                                                                                                  |
| ------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Acquire      | Active or paused, same live controller       | Renew even during pending execution                                                                     |
| Acquire      | Active or paused, another live controller    | `AI_CONTROLLER_BUSY`                                                                                    |
| Acquire      | Active, no live holder                       | Only the unexpired, unclaimed initial lease at version 0 can be claimed. Otherwise `AI_CONTROLLER_LOST` |
| Acquire      | Paused, no live holder                       | Claim unless a pending or blocked Step requires `AI_TURN_RECOVERY_REQUIRED`                             |
| Heartbeat    | Active or paused                             | Require the matching live controller, even during Step. Otherwise `AI_CONTROLLER_LOST`                  |
| Expiry sweep | Active, or paused with outstanding execution | Record a new `controller_expired` pause revision, invalidate execution and remove the lease             |
| Expiry sweep | Paused without outstanding execution         | Remove only the expired lease. Preserve revision and pause reason                                       |

Terminal state or an outdated acquisition version gives `GAME_CONFLICT` before lease checks. Stop dispatch on session or control loss. `AI_TURN_IN_PROGRESS` and `AI_TURN_RECOVERY_REQUIRED` block Resume, Step and another dispatch.

On [AI re-entry](frontend-integration.md#return-refresh-or-server-restart), omit `controllerId` from the versioned [recovery Pause](../architecture/games.md#ai-controller-presence-and-recovery). Reading details alone leaves control and outstanding work intact.

### AI lifecycle walkthrough

Use the [validated example bodies](../examples/ai-lifecycle.json) by name. The file contains alternatives. Use your own IDs and the latest accepted version. Generate a fresh UUID per controller lifetime and per new command.

1. **Choose identity.** An onboarded account can select a matching [saved key](#saved-credential-api). Guests use `bootstrapGuest` on explicit action, wait for the [cookie](#guest-bootstrap) and replace both saved reference fields with `apiKey` in discovery and turn bodies.
2. **Set up.** Call `discoverModels` per AI seat. Models with `moveGeneration: "unsupported"` are [unavailable for selection](../interaction.md#ai-setup). Send `createAiGame` with the selected IDs. The required `parameters` object can be empty.
3. **Play.** At revision 0 send `acquireController` and schedule `heartbeat`. Send `activeTurn` for `configuration.seats[snapshot.turn]`. A successful first move produces active revision 1.
4. **Pause.** Send `pause` with the current controller. Revision 2 is paused at ply 1. Keep renewing the lease. Choose **one** branch.

| From revision 2 | Example                                              | Result                                                                  |
| --------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| Continue        | `resume` with controller                             | Active revision 3. Next turn needs a new command.                       |
| Single move     | `pausedStep` with `step: true` on the AI turn        | Paused or terminal revision 3, without an intermediate active revision. |
| Recover         | Read details, then `recoverPause` without controller | Paused revision 3. Discard the previous controller.                     |

On the recovery branch, reselect credentials after reload. On explicit continuation send `acquireRecoveredController` and restart heartbeats. Either Step at revision 3 or send `resumeRecoveredGame` for active revision 4. A confirmed `abort` there ends at revision 5. Stop heartbeats on completion and use [replay or PGN](#shared-game-routes).

For `createAiHumanGame` human White opens with a move from `legalMoves`. Use [human commands](#commands) for moves and self-resignation. Request inference only when AI is to move.

### Invocation timing

[Attempt records](../../packages/contracts/src/invocation.ts) can change without a move. Only `in_flight` and `interrupted` lack both timing and duration. Unmeasured billing can be null. Unavailable cost or billing carries a reason. Use [measurement rules](../architecture/providers.md#telemetry-and-cost) and [client helpers](frontend-integration.md#telemetry-and-cost) for attribution.

### Polling invocations

`GET /games/:gameId/invocations` rechecks access and returns JSON with `X-Neurochess-Invocation-Revision` on success. Human rooms reject this read. Only AI games produce model attempts.

- Send the opaque revision back in the same header only while retaining that exact report. A match returns 200 with `unchanged: true`. Reuse the report only if game ID, version and pause reason also match.
- A different or absent revision returns the full report. Replace all turns together. Omit the header after a gap or for full refresh. Malformed revisions return 400.

See the [report fixture](../../test/api-responses.ts) and [polling tests](../../packages/client/test/client.test.ts).

### Pause reason

Both report forms carry `pauseReason`. Apply it only when the report's `gameId` and `version` match the paused snapshot. It is null during active play and after termination. See [confirmed AI pauses](../interaction.md#confirmed-ai-pauses) for actions.

| Cause                   | Interpretation                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `manual`                | AI Pause with a controller                                                                                                            |
| `step`                  | One requested AI move completed and left play paused                                                                                  |
| `provider_error`        | Only this cause permits attributing the pause to a failed attempt on the unaccepted logical turn.                                     |
| `invalid_parameters`    | Saved settings failed validation before inference, including when the 422 was lost                                                    |
| `controller_expired`    | Controller presence expired and the server paused play                                                                                |
| `recovery`              | Controller-free Pause from active play without pending work. On an already paused game without pending work, keep the previous cause. |
| `execution_interrupted` | Recovery interrupted pending work including Step, or cancellation stopped an invalid-output retry. Never redispatch automatically.    |

For `provider_error`, find the [logical turn](../architecture/games.md#ai-failure-policy-and-invocation-records) with `turn.ply === snapshot.moves.length + 1` and `turn.acceptedMovePly === null`. Use its color and latest attempt with `outcome === "provider_error"`. With no moves, look for ply 1. Never substitute a failure from a previous accepted move.

## Private room HTTP API

Use a verified, onboarded account to create a room. The opponent can use such an account or an explicitly bootstrapped guest. After a [cookie rejection](#common-http-conventions), follow [room access recovery](frontend-integration.md#recover-room-access) for the original identity. `PROFILE_REQUIRED` or `ROOM_ACCOUNT_UNVERIFIED` requires onboarding or verification. Clear any denied private view.

| Operation                         | Effect and recovery                                                                                                                                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /rooms/creation-operation`  | Request a new operation only on explicit Create. Use its ID before expiry.                                                                                                                                                                                 |
| `POST /rooms`                     | Reserve the owner's slot in a paused, waiting room. An identical retry returns the room with `invitation: null`. A changed color gives `ROOM_OPERATION_CONFLICT`. Unknown, expired, replaced or inaccessible operations give `ROOM_OPERATION_UNAVAILABLE`. |
| `POST /rooms/invitations/resolve` | Read-only. No session required. Returns only joinable or unavailable. The [typed client](frontend-integration.md#private-human-versus-human) can still verify its bound identity.                                                                          |
| `POST /rooms/join`                | Atomically consume the invitation, seat the opponent, reserve their slot and activate White. On fresh Join, an unavailable invitation gives `ROOM_UNAVAILABLE`. The owner using a joinable invitation gets `ROOM_SELF_JOIN`.                               |
| `GET /rooms/:gameId`              | Read the caller's [room view](../../packages/contracts/src/room.ts) with [admission and game state](../product.md#room-lifecycle-and-permissions), their color, permissions and invitation availability. No secret or account identifiers.                 |
| `POST /rooms/:gameId/invitation`  | Waiting owner only. Replace issues a new code. Revoke preserves the slot. Use the game revision and a fresh command ID. Stale or repeated accepted commands conflict without reissuing the code.                                                           |

**Invitations.** Use canonical base64url for 32 random bytes. Only fresh creation or replacement returns the raw value. Share a [fragment link or code](../product.md#invitations-and-entry), never an API URL. If lost, explicitly replace it. A game ID or resolution result grants no private access.

**Join receipts.** Generate a globally unique `commandId` per admission. If the acknowledgement is lost, explicitly retry with the same identity, invitation and UUID even if resolution now says unavailable. An authorized repeat returns the current view. A mismatched invitation or opponent gives `ROOM_UNAVAILABLE`. A 404 after the caller removed their history entry ends access even if the opponent still holds the game.

Join and invitation changes advance the game revision. An [occupied slot](../interaction.md#invitation-entry) blocks an otherwise eligible fresh Create or Join with `GAME_CONFLICT`. The browser must [synchronize the room](frontend-integration.md#synchronize-the-room) before sending [shared commands](#commands) for moves, self-resignation or owner closure. Follow [participant retention](../product.md#shared-room-retention) for replay. Rooms reject AI controller, invocation and turn requests.

### Private room WebSocket protocol

Upgrade `GET /rooms/realtime` with the original HttpOnly cookies and exact `WEB_ORIGIN`. Send no query or subprotocol. Stalled handshakes may time out without a response. Browser clients cannot inspect rejected upgrade responses.

| HTTP status | Handshake rejection                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| 400         | Valid Origin but query fields or `Sec-WebSocket-Protocol` supplied                                      |
| 401         | Missing, invalid or expired session, including an invalid account cookie alongside a valid guest cookie |
| 403         | Missing or mismatched Origin, incomplete profile or unverified account                                  |
| 404         | Ordinary GET without an upgrade, only after the Origin, query and subprotocol checks pass               |
| 429         | Request or connection limit reached. See `Retry-After`.                                                 |
| 503         | Unexpected failure resolving or authorizing the session                                                 |

Send exactly one text subscription. Substitute the authorized game UUID. Accounts replace `guest` with the observed account UUID. The assertion rejects a mismatch. The socket stays bound to its original session and accepts no gameplay commands.

```json
{
  "protocol": 1,
  "type": "subscribe",
  "gameId": "22222222-2222-4222-8222-222222222222",
  "expectedIdentity": "guest"
}
```

Validate [protocol 1 frames](../../packages/contracts/src/room-realtime.ts) and ignore retired connections.

- **`snapshot` and `update`** carry a full viewer-specific `room`. Wait for the initial snapshot before enabling actions. Accept nondecreasing `room.snapshot.version`. Permissions and anonymized player labels can change at the same revision.
- **`presence`** follows the first snapshot. Track `online.white` and `online.black` by connection-local `sequence` starting at 1. A player remains online until their last synchronized tab leaves. Presence changes neither rights nor game state. Only the upgrade can [renew guest access](../architecture/identity-and-credentials.md#guest-sessions-and-identity-precedence) over this connection.
- **`revision`** confirms the server version every 15 seconds after rechecking session and access. Reconciliation sends a fresh snapshot first if the view changed. A mismatch requires a new authenticated subscription.

```json
{
  "protocol": 1,
  "type": "revision",
  "gameId": "22222222-2222-4222-8222-222222222222",
  "version": 3
}
```

[Delivery](../architecture/rooms.md#room-transport-and-browser-entry) can combine notifications and suppress duplicate views. There is no replayable event log. Follow [connection timers and backoff](../architecture/rooms.md#browser-room-reconnection) and [server limits](runtime.md#request-and-socket-limits). Never replay commands on reconnect.

| Close or termination | Meaning                                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1008                 | Invalid subscription (`error` with `INVALID_MESSAGE`), lost access (`access_lost`) or control-frame limit. A close can arrive without JSON. On access loss clear private state and stop reconnecting. |
| 1011                 | Synchronization failure (`error` with `UNAVAILABLE`)                                                                                                                                                  |
| 1013                 | Delivery timeout or excessive buffered data. Reconnect and synchronize.                                                                                                                               |
| Abrupt end           | A missed pong or transport failure can terminate the socket without a close frame.                                                                                                                    |

## Private analysis API

Only an onboarded account can persist its own samples, including in shared rooms. The API rejects guest persistence. Evaluations are untrusted. Reads run no engine or provider. Writes leave canonical play and execution unchanged.

- `GET /games/:gameId/analysis` accepts `limit` 1–128 (default 128) and returns zero through `limit` samples in ascending ply order. The [cursor](../../apps/api/src/analysis/service.ts) contains the game UUID, account UUID and last ply. Keep it private, pass it back unchanged and exclude it from logs. Each page rechecks the account and game.
- `POST /games/:gameId/analysis` accepts 1–32 distinct plies per [batch](#request-body-limits). Each [sample object](../../packages/contracts/src/analysis.ts) is limited to 1 KiB of serialized JSON. The API verifies FEN and history digest against accepted history, including ply 0. No current game version is needed.
- Use the [retained rows](../architecture/analysis.md#private-persistence-and-replacement) and server timestamps after duplicate or competing writes. Keep failed samples unsaved for explicit retry.
- Reads may include earlier registered profiles. Only the [current profile](../architecture/analysis.md#engine-and-analysis-profile) accepts writes. On `profile_obsolete` reload for `currentProfileId` instead of repeating the upload. Check [migration compatibility](migrations.md) before changing persistence or limits.

## Account sessions

[Configure account services](../development.md#local-account-services) to enable email and individual OAuth providers. The [auth allowlist](../../apps/api/src/auth/operations.ts) excludes account linking and built-in deletion. See [session and cookie policy](../architecture/identity-and-credentials.md#account-sessions).

- `GET /api/auth/get-session` observes the actual cookie identity regardless of either assertion header. Compare `user.id` and opaque `session.generation` in memory. Renewal changes expiry without replacing the generation. A new sign-in changes it even for the same account. On change or loss [retire the old client](frontend-integration.md#bind-one-client-to-one-observed-identity). Never persist generation or use it as a credential.
- An absent, forged, expired or revoked account session returns 200 with null. The response expires stale account session cookies presented on the request, leaving the guest cookie untouched. A null result says nothing about guest validity. Wait for the response before [recovering room access](frontend-integration.md#recover-room-access).
- `POST /api/auth/sign-out` revokes the current session and clears auth cookies. Without an expected account it succeeds even with no cookie. With the displayed UUID, absence or mismatch returns 401 and leaves a replacement session intact.

### Account deletion

`POST /api/auth/delete-account` requires explicit confirmation and the [observed account UUID](#common-http-conventions). It accepts no target account in the body. Available before onboarding, it requires sign-in within five minutes. Renewal does not count. On `AUTH_REAUTH_REQUIRED` sign in again and reconfirm.

Success clears cookies after the [deletion transaction](../architecture/identity-and-credentials.md#private-history-and-account-deletion) commits. Only an acknowledgement confirms deletion. After a lost reply a missing session is inconclusive. Never retry automatically. See [shared retention](../product.md#shared-room-retention) and [restore reconciliation](../architecture/identity-and-credentials.md#reconciling-restored-data).

### Email delivery setup

[Enable SMTP](../development.md#email-delivery) for email routes. Disabled mail leaves guest access, session lookup and sign-out available. Registration, verification resend and reset initiation acknowledge receipt without revealing eligibility or delivery.

Delivery starts after commit with bounded timeouts and no automatic retry. Graceful shutdown waits for dispatched mail. Abrupt termination can lose it. After a minute the user may request a new link. Registration may already have succeeded. Log only `auth_email_delivery_failed` and request correlation on failure.

### Email/password API

Follow the [email lifecycle](../product.md#emailpassword-lifecycle). The API accepts no user-supplied identity, profile name or callback URL. Only sign-in establishes a session.

| Operation                                | Effect                                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/sign-up/email`           | Request verification. Username onboarding is separate.                                                                                                                                                  |
| `POST /api/auth/send-verification-email` | Request another signed link bound to the original account UUID.                                                                                                                                         |
| `GET /api/auth/verify-email`             | The token travels only in this callback query. Redirect to `/?auth=email-verified` on success. HTML errors redirect to `/?auth=verification-error&code=AUTH_*`. JSON callers receive structured errors. |
| `POST /api/auth/sign-in/email`           | Require verified email. Read the session separately after login.                                                                                                                                        |
| `POST /api/auth/request-password-reset`  | Send eligible users to `/auth/reset-password` with a `token` fragment. Remove it before rendering.                                                                                                      |
| `POST /api/auth/reset-password`          | Submit the token in the body only. Consumption, password change and revocation of every session commit together. After an uncertain result with a consumed token request a new reset.                   |

### Google and GitHub OAuth

1. `POST /api/auth/sign-in/social` starts [configured OAuth](../development.md#oauth-clients). Open the returned URL in the same browser. Preserve the state cookie. Reject caller-selected callbacks, scopes, direct tokens and linking data.
2. `GET /api/auth/callback/google` and `GET /api/auth/callback/github` require the original state cookie, state and exactly one of `code` or `error`. Only GET callbacks are supported.
3. The API redirects to the configured web origin at `/?auth=signed-in` or `/?auth=oauth-error&code=AUTH_OAUTH_*`. Confirm success by reading the session. Localize cancellation, missing verified email, account conflict and other failures. Never forward code, state, provider prose or tokens.

## Profile API

All three routes derive the account from its cookie. The typed client sends `X-Neurochess-Expected-Account` on reads and writes. No client can supply another identity or an avatar URL.

- `GET /profile` reads without creating a profile.
- `POST /profile/onboarding` claims a [username](../product.md#usernames-and-avatars) atomically. Incomplete profiles block account game and provider operations, including recovery, with `PROFILE_REQUIRED`.
- `POST /profile` renames the user or removes their imported avatar. Removal alone leaves incomplete onboarding unchanged. A rename releases the old name immediately. Concurrent case variants have one winner. `PROFILE_USERNAME_TAKEN` preserves the prior name and avatar.

Render usernames as text. Use initials (first two characters, uppercase, or `?` before onboarding) when an image fails. Accept only [validated HTTPS avatars](../../packages/contracts/src/profile.ts) from a linked Google or GitHub identity. No API fetch, upload or reimport.

## Saved credential API

These routes require an account but work before onboarding. Use the [expected UUID](#common-http-conventions) for all writes. Operations serialize per account.

| Operation                  | Semantics                                                                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /credentials`        | Require explicit opt-in and a fresh ID. An existing ID in this account conflicts without overwriting. Keys and labels can repeat under distinct IDs. A label cannot contain the key. Saving never tests a provider. |
| `GET /credentials`         | List up to 100 records, the account limit, newest first with ID as tiebreaker. Only masked metadata is available.                                                                                                   |
| `POST /credentials/revoke` | Send `{ credentialId, credentialGeneration }` from the confirmed record. Missing, foreign and stale references give the same successful no-op.                                                                      |
| `POST /credentials/clear`  | Remove the account's current records after confirmation.                                                                                                                                                            |

Save and list return a server-generated `credentialGeneration` UUID in the [masked metadata](../architecture/identity-and-credentials.md#saved-credential). Each save gets a new generation, including after an ID is freed. Discovery, AI turns (including Step) and individual revocation require both UUIDs. Supplying only an ID returns 400. A stale pair cannot use or remove a replacement.

Metadata includes a suffix only for keys longer than eight characters whose final four match `[A-Za-z0-9_-]{4}`. No reveal endpoint or plaintext fingerprint exists. Without the [encryption pair](../development.md#environment-contract) saving is unavailable. List, revoke and clear still work.

Follow [save reconciliation and retry](frontend-integration.md#saved-credentials) after a lost response. Revocation affects future Arena dispatches only. It cannot cancel upstream charges, revoke the provider key or erase backups. See [revocation](../product.md#saved-credential-use-and-revocation) and [offline rotation](../credential-rotation.md).

## Private game history

`GET /games/history` lists terminal games for an onboarded account, excluding guest records. Request `limit` 1–50 (default 20). A page can contain zero through `limit` games. Results sort by terminal `updated_at` then UUID, both descending. Pass `nextCursor` unchanged to retain microsecond precision. Null ends pagination. Refresh for new results. A cursor grants no access.

Summaries expose current participant labels without account or guest IDs. AI seats have no human label. A waiting room closed before Join has an unassigned seat. [Retained access](../product.md#shared-room-retention) governs shared entries.

- `POST /games/:gameId/delete` requires matching path and body IDs. An owned or joined unfinished game returns `409 INVALID_GAME_STATE`. Missing, foreign and guest IDs succeed without effect.
- `POST /games/history/clear` skips unfinished games. Every explicit clear takes a new [history boundary](../product.md#private-history-and-deletion) across all pages.

Both require the observed UUID and separate confirmation. Neither returns counts. After removal, private reads by that account return 404. A room opponent can retain access. Refresh before [explicit retry](frontend-integration.md#other-operations).

## Logging and errors

### Failure handling

Use [OpenAPI](#private-openapi-document) for the allowed responses to each operation. The client checks method, path, status and code against [`httpRouteErrors` and `httpErrorStatus`](../../packages/contracts/src/http-errors.ts). [WebSocket](#private-room-websocket-protocol), probes and monitoring have separate formats.

- **JSON errors.** Use `code` for localized feedback and `requestId` for correlation. Discard server prose. [AI-specific codes](../../packages/contracts/src/ai-http.ts) and `profile_obsolete` omit `message`. Only `GAME_CONFLICT` carries an authorized `currentSnapshot`. Check the targeted game ID. Only `profile_obsolete` adds `currentProfileId`.
- **Before route admission.** Any route can reject malformed trusted-proxy input with `400 INVALID_REQUEST` or hit `429 RATE_LIMITED`. Auth also uses `AUTH_RATE_LIMITED`. Honor `Retry-After` even without a readable body. Back off reads, retain pending IDs and require user action for writes. [Provider quota](providers.md) is separate.
- **Auth.** Preserve the bridge's 4xx and 5xx fallbacks, including 400 or 401 for invalid tokens. OAuth initiation failures in the 5xx range use `AUTH_UNAVAILABLE`. Callback redirects may carry `AUTH_OAUTH_FAILED`.
- **422.** `ILLEGAL_MOVE` leaves the position unchanged. `AI_PARAMETERS_INVALID` commits a pause. Read the new revision before continuing.
- **Uncertain writes.** A network failure, cancellation, timeout, server failure or malformed response cannot rule out a commit. A failed CORS preflight can leave no visible response. Apply [operation-specific recovery](frontend-integration.md#reconciliation-and-retries). Never repeat an uncertain inference.

### Diagnostics

Malformed URL encoding (400) and oversized path parameters (414) return [system errors](../../packages/contracts/src/system.ts) with `REQUEST_REJECTED` and no raw URL. If [game restoration](../architecture/games.md#snapshot-reads-and-restoration) detects corrupt history or projections, the API returns `500 INTERNAL_SERVER_ERROR` and leaves the data unchanged. Neither the response nor the logs identify the failing ply.

Disable automatic request logs and Better Auth's console logging and telemetry. Use fixed events, process-local IDs and allowlisted diagnostic names or codes. Redact private paths, unknown auth paths, URL credentials, queries and private fields. Keep raw exceptions, passwords, tokens, cookies, email links and provider data out of logs and reports. Test redaction and errors at new boundaries.

Idle pool errors emit a fixed diagnostic without terminating the API. A 503 from `GET /ready` means the database check failed. See [health checks and database deadlines](runtime.md#health-checks) and [private metrics](runtime.md#private-metrics).

## Compatibility and rollout

HTTP paths are unversioned. Every frame on a room connection uses the subscribed protocol (currently 1).

| Counter                                               | Advances on                                                                                          |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Game `version`                                        | Each accepted game command, including Pause. Pausing after the first move gives revision 2 at ply 1. |
| `ply`                                                 | Each accepted half-move, from zero at the initial position                                           |
| [Invocation revision](#polling-invocations)           | A game revision or report change, even at the same game version                                      |
| [Presence sequence](#private-room-websocket-protocol) | Presence changes per connection. Restarts on reconnect.                                              |

[Before public release](../development.md#pre-release-compatibility) update API, shared schemas, client, consumers, docs and [tests](testing.md#local-iteration) together. Keep validation strict. Avoid parallel formats for test builds. Never probe support by repeating a write or inference.

A change is breaking if a supported request fails or a reader can reject or misinterpret the result. Check required inputs, defaults, status and error codes, removed fields, nullability, enum additions and extra fields at any strict nesting depth. Include access rules, revisions, retries, socket ordering and close behavior. Independent routes and optional response headers are compatible only when safe to ignore.

### After public launch

At launch record supported formats and the rollback window. Use this sequence for later releases.

1. Apply compatible database changes and update the API first. Respect the [single socket owner](../architecture.md#runtime-constraints). Verify already loaded clients against the new API before publishing assets.
2. For breaking changes offer a parallel HTTP version or opt-in projection and negotiate a separate socket protocol as needed. Ship clients that can reconnect and fall back safely.
3. Support both formats through at least the next web release and its rollback window. Retire the old one only after testing refresh for old tabs, reconciling pending commands and confirming rollback no longer needs it. Roll back web first while the API still supports newer tabs.
