# Frontend integration

Use [`@neurochess/client`](../../packages/client/src/index.ts) from an npm workspace. Declare it and `@neurochess/contracts` as workspace dependencies with version `*`. Run `npm run build:packages` at the root before importing the compiled packages. The [shared schemas](../../packages/contracts/src/index.ts) own the wire types. The [API reference](http-api.md) owns endpoints, status codes and response formats.

Import client operations and errors from `@neurochess/client`. Import position types, board helpers and telemetry calculations from [`@neurochess/client/presentation`](../../packages/client/src/presentation.ts).

The client validates requests, responses and room frames. The application owns session observation, user confirmation, page memory, scheduling, navigation and reconciliation. Creating a client sends no requests. There is no automatic command retry, controller, polling loop or room reconnect.

## Bind one client to one observed identity

Use the configured API origin without a path. Serve live credentials over HTTPS. Use `http://localhost:3001` only with local fixtures. Browsers supply the exact web Origin and HttpOnly cookies under the [transport rules](http-api.md#common-http-conventions). A headless transport must provide the configured web Origin, isolate cookies per user and handle Set-Cookie on both login and renewal. The default Node fetch has no browser cookie jar.

```ts
import { createClient, type NeurochessClient } from "@neurochess/client";
import type { AiSeat, GameSnapshot, ProviderCredentialSource } from "@neurochess/contracts";

async function enter(origin: string, lifetime: AbortController, clearPrivateState: () => void) {
  const signal = lifetime.signal;
  signal.addEventListener("abort", clearPrivateState, { once: true });
  const observer = createClient({ origin, expectedIdentity: "guest", signal });
  const initial = await observer.auth.session();

  async function verify(checkSignal: AbortSignal) {
    const current = await observer.auth.session(checkSignal);
    if (
      current?.user.id !== initial?.user.id ||
      current?.session.generation !== initial?.session.generation
    ) {
      lifetime.abort();
    }
  }

  const client = createClient({
    origin,
    expectedIdentity: initial?.user.id ?? "guest",
    signal,
    verify,
    onAccessLost: () => lifetime.abort(),
  });
  return { client, initial };
}
```

Call this example on fresh entry or after the user explicitly chooses guest play. If sign-in was expected and the session is absent, require sign-in or a deliberate switch before using guest operations. The observer only reads session state. The example checks it on each protected operation. In an app, share concurrent checks, refresh on focus and identity-change notifications, and keep observation independent of the protected operation. A renewed `expiresAt` with unchanged account and generation preserves the lifetime. A new sign-in, even to the same account, ends it. [Session generation](http-api.md#account-session-foundation) stays in page memory.

Pass a request-specific `AbortSignal` as the final argument to cancel one operation. Aborting the lifetime also retires sockets and outstanding requests. Both stop waiting for identity verification immediately. Forward the supplied verification signal to dedicated checks. Shared checks can keep their own lifetime, so one departing caller leaves other observers running. Fence all callbacks against the current lifetime and game. Inject `fetch` and `createSocket` in the options for tests. [HTTP examples](../../packages/client/test/client.test.ts) and [room examples](../../packages/client/test/rooms.test.ts) run with `npm run test:unit -- packages/client`.

### Account and guest entry

- Call `auth.register({ email, password })` to request a verification email. The [acknowledgement](http-api.md#email-delivery-setup) confirms receipt of the request. If no email arrives after a minute, call `auth.resend(email)` only when the user requests another link. After following the verification link, sign in with `auth.signIn({ email, password })`. Registration and verification create no session.
- For [password recovery](http-api.md#emailpassword-api), use `auth.forgot(email)` and `auth.reset(token, newPassword)`. Scrub the reset fragment before router startup. Destroy the token after use or departure.
- For Google or GitHub, navigate in the same browser to the validated URL returned by `auth.social("google")` or `auth.social("github")`. Check the [callback outcome](http-api.md#google-and-github-oauth) and observe the session again. Recreate the client after any identity change. Guest games stay separate.
- For an account, call `profiles.get()`. If incomplete, use `profiles.onboard({ username })` before game or provider operations. Use `profiles.update({ username })` or `profiles.update({ avatar: "remove" })` for edits. Render usernames as text and use the [avatar fallback](http-api.md#profile-api).
- Read `games.unfinished()` at Arena entry or `games.getDetails(gameId)` at `/games/<uuid>`. Never bootstrap, pause or acquire during discovery. A first guest read can return 401. Treat that as no known guest game, retire the rejected lifetime and start a fresh guest lifetime for explicit entry. Do not use that shortcut for an account or to recover a lost seat.
- On an explicit guest play or Join action, serialize `auth.bootstrapGuest()` and wait for the guest cookie before discovery or admission. Only this operation can replace an expired guest. A replacement cannot recover that guest's games. One active or paused game occupies the identity's slot across all three modes. Development Sandbox has a separate guest slot and stays outside this client.

### Enabling game actions

`games.getDetails(gameId)` returns the viewer's [game capabilities](http-api.md#game-capabilities). Use them with the returned snapshot. Discard them on identity or revision changes and refresh details after a command or conflict when the controls need updating. Order concurrent reads by request lifetime as AI work can begin or become blocked at the same revision. Creation and command acknowledgements omit these flags. Keep controls that depend on them disabled until a fresh details read succeeds.

The page still checks local readiness. For example, enable Next move only with `capabilities?.canStep`, the required seat credentials and no unresolved command. Acquire or confirm the controller before dispatch. Keep Pause, Stop and self-resignation independent of credential readiness. Follow the normal recovery flow on return or lost acknowledgement even if `requiresRecovery` is false. Rooms require their own synchronized socket view.

## AI versus AI

1. For each seat choose exactly one source. Keep `{ apiKey }` only in page memory by default. An account may choose `{ credentialId }` from `credentials.list()` explicitly. Saving requires separate opt-in and `credentials.save({ credentialId: crypto.randomUUID(), save: true, provider, label, apiKey })`. Only masked metadata returns. Never auto-select a key by provider. [Revocation](http-api.md#saved-credential-api) blocks future dispatches but cannot undo a charge.
2. Call `providers.discover({ provider, ...source })` per seat. Branch on `ok` even on HTTP 200. An empty catalog is possible. Use the returned model ID and [advertised capabilities](../architecture/providers.md#ai-provider-boundary) for parameters. Keep credentials out of configuration.
3. On explicit Start, create the game and claim the initial lease. Keep the canonical URL and the same in-memory owner through this handoff. Only a validated 201 permits it. Use [Start recovery](http-api.md#start-recovery) on uncertainty.

```ts
async function startArena(client: NeurochessClient, white: AiSeat, black: AiSeat) {
  const { snapshot } = await client.games.create({ mode: "ai_vs_ai", seats: { white, black } });
  const controllerId = crypto.randomUUID();
  const current = await client.games.controller({
    action: "acquire",
    gameId: snapshot.gameId,
    expectedVersion: snapshot.version,
    controllerId,
  });
  return { current, controllerId };
}

function commandFor(snapshot: GameSnapshot) {
  return {
    gameId: snapshot.gameId,
    expectedVersion: snapshot.version,
    commandId: crypto.randomUUID(),
  };
}

function requestAiMove(
  client: NeurochessClient,
  snapshot: GameSnapshot,
  controllerId: string,
  source: ProviderCredentialSource,
  step = false,
) {
  return client.games.turn({ ...commandFor(snapshot), controllerId, step }, source);
}
```

4. Immediately schedule `games.heartbeat(current, controllerId)` every **3 seconds** using the latest accepted snapshot. The [lease](../architecture/games.md#ai-controller-presence-and-recovery) lasts **15 seconds**, including the initial unclaimed interval. Renew during inference, a human turn and an intentional pause. Avoid overlapping beats. The client returns the same snapshot on a matching [short acknowledgement](http-api.md#arena-controller-api) or a complete authorized snapshot when the revision advances. Ignore superseded replies. A heartbeat never acknowledges a pending turn.
5. Dispatch one turn for the current AI color using that seat's source. Await a complete snapshot, adopt it if still current and apply the chosen playback delay before the next active AI turn. Keep lifecycle controls available independently. A paused result stops dispatch. Only the API retries invalid model output, up to twice. The third invalid result on one ply commits a technical loss. Provider, quota, timeout and authentication failures pause for explicit continuation.
6. Send `games.lifecycle({ ...commandFor(current), action: "pause", controllerId })` to pause normally. Resume with the same fields and `action: "resume"` under a live lease. Next move calls the turn helper with `step = true` on a paused AI turn. It stays paused unless terminal. Confirm Stop before sending `games.lifecycle({ ...commandFor(current), action: "abort" })` without a controller ID. Stop scheduling on completion, abortion, departure, uncertain inference or loss of control.

### Return, refresh or server restart

Read details again. Send terminal games to [replay](#replay-history-and-analysis). Only Sandbox returns a null configuration. Skip public game recovery in that case. For a human room, [synchronize](#private-human-versus-human) without taking control.

For either unfinished AI mode, on explicit return to the game send a versioned `pause` **without** `controllerId`, even if already paused. This revokes the previous lease and outstanding execution. A read alone cannot do so. Use the returned revision, request fresh seat sources and wait for explicit Resume or Next move. Acquire with a new page UUID first. Resume sends the lifecycle command before dispatch. Next move executes one paused AI turn directly. Never infer permission to play from a recovered game or a saved key.

## AI versus human

Use the same entry, discovery, lease, pause and recovery sequence with one AI source. For a human playing White use `games.create({ mode: "ai_vs_human", seats: { white: { type: "human" }, black: aiSeat } })`. Swap the seats for human Black and request AI White's opening move after acquisition.

On an active human turn, offer only `current.legalMoves`. If a promotion has several UCI choices, prompt for the suffix before `games.move({ ...commandFor(current), move })`. Keep the accepted board until acknowledgement. A 422 `ILLEGAL_MOVE` leaves it unchanged. Dispatch the AI only after the accepted position gives it the turn. Pause and recovery apply on either turn. Only the human seat can resign, including off-turn or paused, with a confirmed `games.lifecycle({ ...commandFor(current), action: "resign", losingColor })`. Stop at the authoritative terminal result.

## Private human versus human

1. A verified, onboarded account requests `rooms.operation()` on explicit Create. Pass its `operationId` and `ownerColor` to `rooms.create({ operationId, ownerColor })` within ten minutes. Waiting reserves the owner's slot. Share the issued invitation only by code or `/rooms/join#invite=…`. A lost code requires explicit replacement. The waiting owner can use `rooms.invitation({ ...commandFor(current), action: "replace" })` or `"revoke"`. Revocation leaves the room open.
2. Scrub the fragment before routing and hold the invitation only in memory. `rooms.resolve(invitation)` is anonymous and read-only. On explicit Join use a verified, onboarded account or bootstrap a guest first. Call `rooms.join({ invitation, commandId: crypto.randomUUID() })`. Admission consumes the invitation, seats the opposite color and starts White. Clear the code on success, exit, pagehide or identity change. Never pass it through sign-in redirects.
3. Both clients enter the private game URL. Read `rooms.read(gameId)` and call `rooms.connect(gameId, { message, disconnected }, signal)`. Save the returned close function. The client sends the [protocol 1 subscription](http-api.md#private-room-websocket-protocol) with the observed identity. Disconnection leaves the game state unchanged.
4. Enable actions only after the current socket's first full `snapshot`. Adopt full `snapshot` and `update` views monotonically, including equal-version player anonymization. Follow the latest viewer capabilities. Compare `revision.version` with the accepted version. Track `presence.sequence` separately per connection, starting over on reconnect. Presence grants no permissions.
5. Use the latest synchronized `room` for [HTTP game commands](http-api.md#shared-game-routes).
   - On the viewer's turn, submit a legal move with `games.move({ ...commandFor(room.snapshot), move })`.
   - After joining, either player can confirm resignation, even off-turn. Use `games.lifecycle({ ...commandFor(room.snapshot), action: "resign", losingColor: room.viewer.color })`.
   - Only the owner can confirm closure of a waiting or joined room. Use `games.lifecycle({ ...commandFor(room.snapshot), action: "abort" })`.

There is no room Pause, Resume, AI lease or disconnect forfeiture. Completion or closure releases the occupied slots. Close the subscription on departure.

`createClient` rejects an invalid `expectedIdentity` synchronously. An invalid game ID or subscription identity makes `rooms.connect` throw `ApiFailure("malformed")` synchronously, before opening a socket. Catch it at the call site, clear the connection timer and correct the input. The client skips `disconnected` in this case. Do not schedule a reconnect.

Follow the [room timeouts and retry schedule](../architecture/rooms.md#browser-room-reconnection). Start the connection timer before `rooms.connect` so it covers identity verification. Switch to the inactivity timer on the first valid frame and reset it on each subsequent message.

On timeout, disconnect, malformed frame, server error or revision mismatch, retire the socket, clear presence and disable commands. Keep the last authorized board visible. Use one retry path because an `error` frame also triggers `disconnected`. Reset the retry count only on a fresh `snapshot` or explicit Retry after exhaustion. Never resubmit commands on reconnect. On `access_lost`, clear the private view and stop.

## Reconciliation and retries

Keep one unresolved operation's original inputs in memory. Use the current aggregate `version`, never the move count. A new decision gets a fresh UUID. Reject late results from old identities, views and revisions. For every row below apply the [HTTP failure policy](http-api.md#failure-handling).

- Handle `RequestFailure.kind` before mapping a code to localized copy. `local` is a failed local precondition. Treat `network`, `timeout`, `malformed` and `cancelled` as unconfirmed outcomes. Cancellation cannot undo a commit or charge. Ordinary transport has a 10-second deadline, discovery 35 seconds and inference 190 seconds. The budget includes verification before dispatch except for credentials, whose transport timer starts after that check. It ends when the response body arrives. A subsequent session read has its own deadline.
- A failed identity check raises `IdentityVerificationFailure` with `kind: "verification"`. For `phase: "beforeRequest"` the main request was never sent. For `phase: "afterResponse"` the client withholds the private result, including any conflict snapshot. The write may have committed. Honor any `retryAfterSeconds` from the check, verify access and reconcile by reading state before another decision. For example, if Start returns 201 and the session read returns 429, check `games.unfinished()` after the wait. Never resend Start automatically.
- A validated `api` rejection carries a status and code. Only `GAME_CONFLICT` includes an authorized `currentSnapshot`. Retire the rejected command, adopt the latest authorized position and refresh details or the room view. Never rebase a move, resignation, invitation change or Stop automatically. Other 409s carry no snapshot. On 401, `PROFILE_REQUIRED`, lost room verification or a private 404, retire the affected state and check access before continuing.
- A 429 from the requested endpoint raises `RequestRateLimitFailure`. Honor `retryAfterSeconds` even with no readable response body. Pause polling, preserve the pending operation and allow writes only on a new user action after the wait. The client bounds the wait to valid 1–3600 second values and falls back to 60 seconds. A provider quota result uses the AI flow separately.

| Operation                                                                                     | Lost reply, conflict or reload                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session, profile, details, snapshot, history, telemetry, replay, PGN, analysis and room reads | Repeat authorized reads with backoff. Drop stale results. Restart pagination on identity change. Invitation resolution can repeat only while the code is still in memory.                                                                                                                                                                                    |
| Guest bootstrap and model discovery                                                           | Serialize bootstrap. Check access again before explicit retry. Repeat discovery with an explicitly selected source. Neither authorizes a game or a turn.                                                                                                                                                                                                     |
| Registration, verification, password reset and sign-in                                        | Check session after sign-in or OAuth. Offer explicit resend, sign-in or a new reset flow as applicable. Never replay a callback, token or password automatically.                                                                                                                                                                                            |
| Profile, sign-out and account deletion                                                        | Re-read profile or session. Resolve username conflicts explicitly. Only a confirmed deletion response proves success. Missing session alone is inconclusive. Deletion needs confirmation and sign-in within five minutes.                                                                                                                                    |
| Credential save, revoke or clear                                                              | List metadata and reconcile the original save UUID before any explicit retry. A missing row cannot exclude a late save. A duplicate ID never overwrites a row. Revoke can repeat for the same record, but IDs can be reused. Reconfirm the current scope before clearing.                                                                                    |
| AI Start                                                                                      | No receipt. Read `games.unfinished()` with the same identity after uncertainty or slot conflict. An empty read cannot exclude a late commit. Show the reference, mode and seats. Discard setup keys, offer explicit return or a new Start after checking again.                                                                                              |
| Acquire or heartbeat                                                                          | Stop dispatch and heartbeats on failure. `AI_CONTROLLER_BUSY` indicates competing control. `AI_CONTROLLER_LOST` requires recovery. Read details and follow explicit return. Never silently take over.                                                                                                                                                        |
| Human move, Pause, Resume, resignation, Abort and invitation change                           | Read the current snapshot or room. At the same revision an explicit retry uses the identical body and ID. An accepted duplicate conflicts. At a newer revision discard the old action. After reload recover by mode. Replacement secrets cannot be recovered from a retry.                                                                                   |
| Recovery Pause                                                                                | An unresolved Pause at the same revision can be retried verbatim. If an ordinary Pause settled, still fence with a controller-free Pause. Only recovery can issue a new Pause against a newer unfinished revision. Bound reconciliation to three attempts, then require explicit Retry.                                                                      |
| AI turn or paused Step                                                                        | Never resend automatically, even with the same ID. Stop the loop, read details and fence unfinished work with recovery Pause. `AI_TURN_IN_PROGRESS` or `AI_TURN_RECOVERY_REQUIRED` blocks continuation. Reconcile cancellation and adapter failure before a new decision. `AI_PARAMETERS_INVALID` already committed a pause without inference.               |
| Room operation, creation and Join                                                             | Lost operation issuance can be replaced explicitly. Retry creation with the same operation and color before expiry. A repeated success omits the code. Retry Join with the identical invitation, command UUID and identity even if resolution now says unavailable. After losing in-memory identifiers, check the unfinished slot and account history first. |
| History deletion or clear                                                                     | Refresh first. Individual deletion can repeat explicitly. Each clear can include newly finished games and needs fresh confirmation.                                                                                                                                                                                                                          |
| Analysis upload                                                                               | Re-read retained samples. Explicitly retry unsaved samples. `AnalysisProfileObsolete` requires reloading the current profile. Do not resume play or repeat inference.                                                                                                                                                                                        |

## Telemetry and cost

For AI games, use `games.invocations(gameId)` for the first read, manual refresh and recovery. During play, pass the last unmodified report to `games.pollInvocations(gameId, report)`. It returns that object on an [unchanged response](http-api.md#polling-invocations), otherwise a complete replacement. The client associates the revision with the object in memory. Copies and new clients use full reads. The client rejects missing or malformed response revisions. Replace the report as a unit to avoid counting attempts twice. Allow manual refresh after completion.

Serialize reads. If a manual refresh arrives during a poll, use a complete replacement from that poll or follow an unchanged response with one full read. After malformed telemetry, keep the last valid report visible and omit the revision until a full read succeeds. A network error or `429` alone preserves the revision. Respect `Retry-After` and cancel queued reads on departure or revision change.

Attempts can change without a new game revision. Discard older reports and re-read the snapshot if a report is newer. Both full and unchanged reports include `pauseReason`. Apply it only to the matching paused game and version. It is `null` outside a pause. Only `provider_error` permits attributing the pause to a failed attempt. See the [pause causes](http-api.md#pause-reason).

Use `acceptedAttempt(report, ply)` for the accepted move's measurements and commentary. `moveCost(report, ply)` includes all attempts on its logical turn. `operationalTotals(details, report)` includes failed attempts and exposes incomplete coverage. Each attempt includes [timing](http-api.md#invocation-timing), which is null only for in-flight or interrupted attempts. Use `timing.inferenceMs` for measured inference, keep catalog time separate and never sum cumulative `turnElapsedMs`. The service duration `durationMs` measures a different interval. Preserve missing tokens, timing and cost as unknown. Zero is a measurement. Use the [stored 12-decimal USD estimates](../architecture/providers.md#telemetry-and-cost) and display a known subtotal separately from an unavailable total. Render provider text as untrusted text.

## Replay, history and analysis

- Open `completed` or `aborted` games with `games.replay(gameId)`. Keep the replay cursor separate from the accepted board. Use `initialFen` for ply zero and each recorded FEN thereafter. Match the snapshot and `games.pgn(gameId)` to the same game and version before exporting the canonical PGN unchanged. Aborted games keep `*`. No controller or key is needed.
- For accounts, use `history.list({ limit: 20 })`, then pass each non-null `nextCursor` unchanged. Confirm `history.deleteGame(gameId)` or `history.clear()`. Removing a shared result removes only that account's retained access and samples. See [shared retention](../product.md#shared-room-retention). Guests have no history list.
- Run [Stockfish in a browser worker](../architecture/analysis.md) independently of play. Prioritize the displayed position, then backfill the initial position and accepted UCI prefixes. Bind every sample to its ply, exact FEN, history digest and engine profile. Show missing scores as gaps, positive centipawns for White and mate separately. Never send evaluations or opponent commentary to a model.
- Only accounts persist their own samples. Page through `analysis.read(gameId, cursor)` and use `analysis.write(gameId, samples)` for 1–32 distinct plies per batch. Use the [retained rows](http-api.md#private-analysis-api) returned by the server. Guests keep samples in memory.

On departure or pagehide, cancel game requests and timers, close sockets, terminate workers, erase raw keys, invitation codes and private views, and ignore late results. A restored page must observe identity again and recover by mode. Clear all identity-scoped data on sign-out, replacement or access loss. Never put credentials, session markers, private payloads or raw errors in storage, analytics, logs, router state or URLs. Only the documented one-time entry fragments carry secrets. For diagnostics use validated codes and the optional process-local request ID.
