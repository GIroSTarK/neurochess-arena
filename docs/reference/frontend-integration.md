# Frontend integration

Use [`@neurochess/client`](../../packages/client/src/index.ts) for the three modes. Declare it and [`@neurochess/contracts`](../../packages/contracts/src/index.ts) as workspace dependencies at `*`. Run `npm run build:packages` before importing compiled packages.

The client validates HTTP requests, responses and room frames. Construction sends nothing. Your application owns confirmation, scheduling, cancellation and [recovery](#reconciliation-and-retries). The client never acquires control, polls, reconnects or repeats commands on its own.

- For wire formats and status codes, see the [HTTP and WebSocket reference](http-api.md).
- Follow the browser rules for [private data and storage](../architecture/browser.md#private-data) and [disposal](../architecture/browser.md#3-leaving-while-the-model-thinks).
- For navigation, invitations and auth returns, see [browser routes](browser.md#browser-routes).

## Bind one client to one observed identity

Supply an HTTPS origin without a path. Reserve `http://localhost:3001` for local fixtures. Browsers send the [web Origin and cookies](http-api.md#common-http-conventions). A headless transport must set that Origin, isolate each user's cookies and handle Set-Cookie on login and renewal. Node fetch has no browser cookie jar.

```ts
import { createClient, type NeurochessClient } from "@neurochess/client";
import type { GameSnapshot, ProviderCredentialSource } from "@neurochess/contracts";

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

Use this example on fresh entry or explicit guest continuation. Apply the [account intent rules](../architecture/browser.md#identity-lifetimes) before guest operations, including when storage is unavailable. Renewal preserves the binding. A different account or [session generation](http-api.md#account-sessions) retires it, even for the same user.

- `enter` uses a separate observer for session reads. A mismatch aborts the lifetime, cancelling protected work. A thrown verification error has [different recovery rules](#reconciliation-and-retries).
- Pass a final `AbortSignal` to cancel one operation. Aborting the lifetime retires all requests and sockets. Either stops waiting for verification immediately. Forward the check signal for dedicated reads. [Shared checks](../architecture/browser.md#identity-lifetimes) need their own lifetime.
- Inject `fetch` and `createSocket` for tests. Run `npm run test:unit -- packages/client` for [HTTP](../../packages/client/test/client.test.ts) and [room](../../packages/client/test/rooms.test.ts) examples.

### Account and guest entry

Method names below omit the `client.` prefix. After intentional identity changes, observe the session again.

- **Email.** `auth.register({ email, password })` requests [verification](http-api.md#email-delivery-setup). If no email arrives after a minute, offer `auth.resend(email)` on request. Use `auth.forgot(email)` and `auth.reset(token, newPassword)` for [password recovery](http-api.md#emailpassword-api). Registration, verification and reset all require a separate `auth.signIn({ email, password })`.
- **OAuth.** Open the validated URL from `auth.social("google")` or `auth.social("github")` in the same browser. Check the [callback](http-api.md#google-and-github-oauth) and observe the session again. Rebind on identity change. Guest games stay separate.
- **Account.** Read `profiles.get()`. For an incomplete profile, call `profiles.onboard({ username })` before game or provider operations. Use `profiles.update({ username })` or `profiles.update({ avatar: "remove" })` for [profile edits](http-api.md#profile-api). Bind `auth.signOut()` and `auth.deleteAccount()` to the displayed account.
- **Guest.** Follow [first guest entry](../architecture/browser.md#first-guest-entry) for `games.unfinished()` and its initial 401. Serialize `auth.bootstrapGuest()` across tabs sharing the guest cookie. Call it only on explicit Load models, Start or Join. Wait for the [guest cookie](http-api.md#guest-bootstrap) before discovery, creation or admission.

### Enabling game actions

`games.getDetails(gameId)` supplies [viewer capabilities](http-api.md#game-capabilities). Creation and command replies omit them. Discard them on identity or revision change. Refresh after Pause, Step or conflict. Order reads by request as reservations can change at the same version.

Apply [AI action permissions](../architecture/browser.md#ai-game-session) before dispatch. Resume requires `canResume` and Next move requires `canStep`. Missing flags block the corresponding actions. A false `requiresRecovery` never bypasses [re-entry](#return-refresh-or-server-restart) or [lost-response recovery](#lost-ai-turn-response). Rooms use synchronized permissions.

Before enabling Resume or Step, require a non-null [pause reason](http-api.md#pause-reason) from an invocation report read under the current identity for the same `gameId` and paused `version`. For `provider_error`, identify the failed attempt on the unaccepted turn. Apply [pause restrictions](../interaction.md#confirmed-ai-pauses) before acquiring control and recheck before dispatch.

Without that evidence, block Resume and Step even when the flags allow them. Follow [report refresh and backoff](#telemetry-and-cost) for missing, failed or stale reads. A transient poll failure preserves a previously confirmed cause for the same pause. Discard it on identity, game or revision change. Recovery Pause requires neither the report nor these flags.

### Saved credentials

For a new [explicit save](../interaction.md#saved-keys), generate `credentialId` once with `crypto.randomUUID()`. Call `credentials.save({ credentialId, save: true, provider, label, apiKey })`. Only masked metadata returns.

On **Provider keys**, clear the submitted key even on uncertainty. In [setup and Restore keys](../interaction.md#credential-and-telemetry-rules), keep the seat's tab key for its [normal lifetime](../architecture/identity-and-credentials.md#session-only-credential). Never retain a separate copy for retry.

For an [unconfirmed save](#was-the-write-sent), keep only the original UUID and non-secret metadata in the pending operation for the same account. Refresh `credentials.list()` and compare the ID, provider and label. A missing row cannot exclude a late commit.

If the ID is absent, require explicit confirmation to retry with the original UUID, provider and label. Reuse the original seat's tab key only if its source and key have remained unchanged. Otherwise require re-entry of the original key. Never substitute a replacement key or allocate another UUID while the save is unresolved.

On `CREDENTIAL_CONFLICT`, refresh the list too. If the ID exists, show the current masked record and flag any differences. Do not retry against an occupied ID. A duplicate ID never overwrites a record.

When the user selects a key or confirms an individual revocation, capture `{ credentialId, credentialGeneration }` from that record’s masked metadata. Use that pair unchanged for discovery, turns and `credentials.revoke({ credentialId, credentialGeneration })`. Never fill in a newer generation by ID. A replacement requires a fresh choice.

Confirm `credentials.clear()` separately. [Revocation](http-api.md#saved-credential-api) blocks future dispatches but cannot undo a charge.

## AI versus AI

1. Choose [one source per seat](../interaction.md#credential-and-telemetry-rules). Use `{ apiKey }` in memory or explicitly select `{ credentialId, credentialGeneration }` from `credentials.list()`. Never match automatically by provider.
2. Call `providers.discover({ provider, ...source })` per seat. Check `ok` even on HTTP 200. A catalog can be empty. Use only returned model IDs and [supported parameters](../architecture/providers.md#ai-provider-boundary).
3. On Start, call `games.create({ mode: "ai_vs_ai", seats: { white, black } })` without keys. Only a validated 201 authorizes [handoff](../architecture/browser.md#start-handoff). Retain the created game before claiming control so a failed claim cannot be mistaken for failed creation.

Give each decision a fresh command UUID. Use the [accepted game version](http-api.md#compatibility-and-rollout) even when the ply count is unchanged.

```ts
function commandFor(snapshot: GameSnapshot) {
  return {
    gameId: snapshot.gameId,
    expectedVersion: snapshot.version,
    commandId: crypto.randomUUID(),
  };
}

async function acquire(client: NeurochessClient, snapshot: GameSnapshot) {
  const controllerId = crypto.randomUUID();
  const current = await client.games.controller({
    action: "acquire",
    gameId: snapshot.gameId,
    expectedVersion: snapshot.version,
    controllerId,
  });
  return { current, controllerId };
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

Claim the initial lease with `acquire`. Schedule `games.heartbeat(current, controllerId)` immediately using the [controller schedule](../architecture/games.md#ai-controller-presence-and-recovery) and latest snapshot. Avoid overlap. A [short acknowledgement](http-api.md#arena-controller-api) returns the same snapshot. Newer revisions return full snapshots. Ignore superseded replies. Heartbeats never acknowledge turns.

| Intent                        | Call with the current snapshot                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| Play one active AI turn       | `requestAiMove(client, current, controllerId, source)` with the moving seat's source                 |
| Pause                         | `games.lifecycle({ ...commandFor(current), action: "pause", controllerId })`                         |
| Resume with a live lease      | `games.lifecycle({ ...commandFor(current), action: "resume", controllerId })` before continuous play |
| Next move on a paused AI turn | `requestAiMove(client, current, controllerId, source, true)` directly. Stay paused unless terminal   |
| Confirmed Stop                | `games.lifecycle({ ...commandFor(current), action: "abort" })`                                       |

Observe the [controlling tab rules](../product.md#controlling-tab) in both AI modes. In AI versus AI, wait for a complete, still-current turn response and the [selected delay](../interaction.md#delay-between-moves) before dispatching again. Keep lifecycle controls available. Stop dispatch on pause. Only the API retries [invalid model output](../product.md#failure-policy).

### Return, refresh or server restart

Read game details first. Open terminal games in [replay](#replay-history-and-analysis) and synchronize unfinished [rooms](#private-human-versus-human). Discovery alone never changes play.

On a new visit to either unfinished AI mode, follow the [recovery Pause rules](#game-commands). Call `games.lifecycle({ ...commandFor(current), action: "pause" })` **without `controllerId`**. This revokes previous control and outstanding execution even on a human turn or an already paused game. Use the returned revision, refresh details and request fresh seat sources. On explicit Resume or Next move, acquire a new controller first.

## AI versus human

Follow the AI sequence with one source. Use `games.create({ mode: "ai_vs_human", seats: { white: { type: "human" }, black: aiSeat } })` for human White. Swap seats for human Black and let AI White open after acquisition.

Send `games.move({ ...commandFor(current), move })` only on the active human turn. Choose from `current.legalMoves`, including an explicit promotion suffix. Keep the accepted board until acknowledgement. `422 ILLEGAL_MOVE` leaves it unchanged. When the accepted position gives AI the turn, dispatch as soon as eligible without a pacing delay.

Only the human can confirm `games.lifecycle({ ...commandFor(current), action: "resign", losingColor })` for their own color, including off-turn or paused.

## Private human versus human

- **Create.** A verified, onboarded account requests `rooms.operation()` on explicit Create. Call `rooms.create({ operationId, ownerColor })` within ten minutes. Share only the issued code or [invitation link](../product.md#invitations-and-entry). A waiting owner can use `rooms.invitation({ ...commandFor(current), action: "replace" })` or `"revoke"`. Revocation leaves the room open.
- **Resolve.** The [endpoint](http-api.md#private-room-http-api) is read-only and requires no session or guest bootstrap. `rooms.resolve(invitation)` still sends the bound client's identity headers and runs its configured verification before the request and after success. Expect only `joinable` or `unavailable`.
- **Join.** On explicit Join, use a verified, onboarded account or bootstrap a guest. Call `rooms.join({ invitation, commandId: crypto.randomUUID() })`. Admission consumes the invitation, assigns the opposite color and starts White. Follow [room entry](../architecture/browser.md#private-rooms) for invitation disposal.

### Recover room access

A successful guest bootstrap or unfinished-slot read can coexist with a [stale account cookie](http-api.md#common-http-conventions) that blocks protected room HTTP and socket upgrades.

1. On a protected 401 or `access_lost`, clear the private view and retire the old scope. Recheck `auth.session()` outside it. A failed check leaves entry blocked. Offer **Retry** after any cooldown. A socket disconnect alone follows [reconnection](../architecture/rooms.md#browser-room-reconnection).
2. Apply the [session response](http-api.md#account-sessions) before any new room request. If an account is present, follow account entry. Never sign out a replacement account to recover a guest or send an unasserted sign-out.
3. With no account, follow [guest intent](../architecture/browser.md#identity-lifetimes). Use the original guest cookie in a fresh scope. Offer **Return to game** for a matching unfinished slot or retry the original room read on request. [Synchronize](#synchronize-the-room) unfinished play. Never bootstrap to recover a seat or resend Join automatically.
4. If access is still denied, keep the room hidden. A missing or expired guest cookie cannot be replaced to regain the seat. Before a fresh admission, reopen or re-enter the invitation if discarded and require explicit Join.

### Synchronize the room

1. Read `rooms.read(gameId)`. Start the [connection timer](../architecture/rooms.md#browser-room-reconnection) before `rooms.connect(gameId, { message, disconnected }, signal)` to include verification. Save its close function. The client sends the [subscription](http-api.md#private-room-websocket-protocol).
2. Catch synchronous `ApiFailure("malformed")` for invalid subscription inputs. Clear the timer and correct the input. No socket opens or `disconnected` callback runs. Invalid `expectedIdentity` already fails at client construction.
3. Require the current connection's full `snapshot` before commands. Follow [reconnection rules](../architecture/rooms.md#browser-room-reconnection) for timers, backoff and access loss. Handle an `error` frame and the following `disconnected` once. Never resend a command on reconnect.
4. Apply [room updates](../architecture/browser.md#7-socket-lost-just-after-a-human-move) in version order and use the latest synchronized permissions. Close the subscription on completion or departure.

Send [room commands](http-api.md#shared-game-routes) over HTTP.

- **Your turn.** `games.move({ ...commandFor(room.snapshot), move })`
- **Either player after joining, even off-turn.** Confirm `games.lifecycle({ ...commandFor(room.snapshot), action: "resign", losingColor: room.viewer.color })`
- **Owner of a waiting or joined room.** Confirm `games.lifecycle({ ...commandFor(room.snapshot), action: "abort" })`

## Reconciliation and retries

Keep exact inputs in memory only while an unresolved operation permits an [identical retry](#game-commands). Never queue serialized request bodies or copy secrets into retry state. Leave secrets with their [designated owners](../architecture/browser.md#private-data) for their normal lifetimes.

- For an [unconfirmed AI turn or Step](#lost-ai-turn-response), keep the command ID and last accepted board. Never resend that inference.
- For Join, reuse the original invitation only while the same visit still holds it.
- A pending [Save](#saved-credentials) holds only the original UUID and non-secret metadata. Clear the submitted key on **Provider keys** even if the reply is lost. In setup and **Restore keys**, the seat keeps its tab key.

Reject replies from old identities, views or revisions. Check `RequestFailure.kind` before mapping a [validated code](http-api.md#failure-handling) to localized copy. Use the optional process-local request ID for diagnostics. Keep credentials, private data and raw errors out of diagnostics. Never display server prose.

### Was the write sent?

Validate inputs before dispatch. `kind: "api"` means the client validated the [error response](http-api.md#failure-handling). It does not prove rejection. Use the validated status and code when applying these checks in order.

1. **Local failure.** `local` rules out dispatch. `malformed` can also come from local argument validation. If you know the request never left, correct the input or state. Otherwise preserve uncertainty.
2. **Verification failure.** `IdentityVerificationFailure` (`verification`) at `beforeRequest` rules out dispatch of the main request. At `afterResponse` the client withholds the result, including any conflict snapshot. Treat the write as unconfirmed. Honor `retryAfterSeconds` and recheck access. For example, after a 201 followed by a session-check 429, wait and read `games.unfinished()`. Never repeat Start automatically.
3. **Unconfirmed write.** If dispatch cannot be ruled out, treat cancellation, timeout, network failure, a malformed reply or any 5xx as unconfirmed. This includes a validated `500 INTERNAL_SERVER_ERROR`. A lifetime abort can produce `cancelled` even during verification. Cancellation cannot undo a commit or charge. [Never resend uncertain inference](#lost-ai-turn-response).
4. **Authentication and access.** Treat `AUTH_INVALID_CREDENTIALS` and `AUTH_INVALID_TOKEN` as [form errors](../interaction.md#authentication-and-profile) even on 401. Keep the current session. Other validated 401 responses and `PROFILE_REQUIRED` trigger `onAccessLost`. Follow [identity recovery](../architecture/browser.md#identity-lifetimes), including the [initial guest lookup exception](../architecture/browser.md#first-guest-entry). On lost room verification or a private 404, clear affected data and recheck access.
5. **Other outcomes.** For 429, [preserve the operation and wait](#deadlines-and-rate-limits). For `422 AI_PARAMETERS_INVALID`, read the committed pause.
6. **Conflict or rejection.** Only `GAME_CONFLICT` supplies `currentSnapshot`. Accept the authorized snapshot without regressing and refresh permissions. Never rebase automatically. Apply the recovery rules for [game commands](#game-commands) or [other operations](#other-operations). Retire a rejected command only when rejection is confirmed.

### Deadlines and rate limits

The [transport deadline](../../packages/client/src/transport/http.ts) covers the request through full body receipt. It defaults to 10 seconds, with 35 for discovery and 190 for inference. It includes pre-dispatch verification except for credential management, whose timer starts afterwards.

The transport stops its timer before post-response verification, including for a conflict snapshot. **Give the verifier its own deadline.** The [example](#bind-one-client-to-one-observed-identity) calls `auth.session()` with a separate HTTP deadline. Otherwise credential pre-checks and all post-checks can wait indefinitely until the operation or lifetime is cancelled.

HTTP 429 raises `RequestRateLimitFailure` even with an unreadable body. The client reads `Retry-After` and exposes `retryAfterSeconds` (1–3600 seconds, fallback 60). Within the shared lifetime, the [transport](../../packages/client/src/transport/http.ts) rejects early repeats for the same origin, method, path and expected identity locally.

Pause polling and preserve the operation. Writes require fresh user action after the wait. Provider quota follows the AI pause flow separately.

### Lost AI turn response

An unconfirmed turn or Step may already have incurred a charge. **Never resend the original inference request**, even on user action or with the same ID.

1. Keep the command identity and last accepted board. Stop inference, delay timers, heartbeats, polling and automatic reconciliation. A focus change or a same-version read cannot settle the turn.
2. Only **Synchronize and pause** starts recovery in the open view. Read fresh authorized details. Accept a terminal result immediately. Follow the [order for concurrent commands](../architecture/browser.md#uncertain-commands) before sending any Pause.
3. Apply the [recovery Pause limit](#game-commands). Retry any unresolved Pause at this version verbatim. Unless that retry established a controller-free Pause, send a Pause without `controllerId` against the latest unfinished revision, even if already paused. An ordinary Pause, successful or conflicting, still requires this step.
4. After successful recovery, refresh capabilities, check sources and apply [pause restrictions](../interaction.md#confirmed-ai-pauses). A new controller and explicit Resume or eligible Next move authorize a **new** command. The same logical turn keeps its invalid-output count.

### Game commands

Use a versioned **recovery Pause** without `controllerId` on AI re-entry, controller recovery and [lost-turn reconciliation](#lost-ai-turn-response). Allow at most three Pause dispatches per recovery sequence, including the first dispatch and any verbatim Pause retry in that sequence. Only explicit recovery may advance a failed Pause to a newer unfinished revision, and only on a confirmed `GAME_CONFLICT`. Stop on terminal state, successful controller-free Pause or uncertainty. After exhaustion require explicit **Retry**.

| Operation                                                                | Recovery                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AI Start lost, withheld or blocked by an occupied slot                   | [No creation receipt](http-api.md#start-recovery). Drop setup keys. Check `games.unfinished()` under the same identity. Show reference, mode and seats for **Return to game**. An empty read leaves uncertainty. Let the user check again before a new Start. Stop on access loss.                                 |
| Acquisition or heartbeat failure                                         | Stop dispatch and renewal. Read details. `AI_CONTROLLER_BUSY` signals competing control. `AI_CONTROLLER_LOST` requires recovery. Never take over silently.                                                                                                                                                         |
| Unconfirmed move, Pause, Resume, resignation, Abort or invitation change | Read `games.getSnapshot(gameId)` or the room. Only the user can retry at the same version with identical ID and body. Synchronize rooms first. A duplicate conflicts. A newer revision retires the operation. Lost codes require replacement. After reload follow [mode recovery](../product.md#recovery-by-mode). |
| Validated `409 AI_TURN_CANCELLED` or `AI_ADAPTER_UNAVAILABLE`            | [No reservation or dispatch](http-api.md#ai-provider-and-game-api) for this request. Refresh details and check control. Resolve adapter availability if needed. Require a fresh decision and command ID.                                                                                                           |
| Unconfirmed turn or Step                                                 | Client-side `cancelled` after possible dispatch leaves the outcome unknown. [Synchronize and pause](#lost-ai-turn-response). `AI_TURN_IN_PROGRESS` and `AI_TURN_RECOVERY_REQUIRED` block continuation.                                                                                                             |
| Confirmed provider pause                                                 | Restore affected keys if needed. Continue only on [user action](../interaction.md#confirmed-ai-pauses) with a new command.                                                                                                                                                                                         |
| `AI_PARAMETERS_INVALID`                                                  | Read the committed pause. No inference occurred. Changing settings requires a [new game](../interaction.md#confirmed-ai-pauses).                                                                                                                                                                                   |
| Room operation, Create or Join                                           | Explicitly replace a lost operation. Retry creation with the same operation and color before expiry. A repeat omits the code. Retry Join with the same invitation, UUID and identity even if resolution now says unavailable. Without inputs check the unfinished slot and eligible history first.                 |

### Other operations

| Operation                                              | Recovery                                                                                                                                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authorized reads                                       | Observe backoff. Drop stale results and restart pagination on identity change. Invitation resolution can repeat only with the code still in memory.                                           |
| Guest bootstrap and model discovery                    | Serialize bootstrap. Recheck access before explicit retry. Repeat discovery with an explicitly selected source. Neither authorizes a game or a turn.                                          |
| Registration, verification, password reset and sign-in | Check session after sign-in or OAuth. Offer explicit resend, sign-in or a new reset flow. Never replay a callback, token or password automatically.                                           |
| Profile, sign-out and account deletion                 | Re-read profile or session. Resolve username conflicts explicitly. A missing session cannot confirm [account deletion](http-api.md#account-deletion).                                         |
| Credential save, revoke or clear                       | [Reconcile the original save](#saved-credentials) before explicit retry. Refresh and repeat revocation only for the confirmed ID and generation. Reconfirm the current scope before clearing. |
| History deletion or clear                              | Refresh first. Individual deletion can repeat explicitly. Each clear can include newly finished games and needs fresh confirmation.                                                           |
| Analysis upload                                        | Re-read retained samples. Explicitly retry unsaved samples. `AnalysisProfileObsolete` requires reloading the current profile. Never resume play or repeat inference.                          |

## Telemetry and cost

- Use `games.invocations(gameId)` for the initial read, recovery and manual refresh, including after completion. Pass the last unmodified report to `games.pollInvocations(gameId, report)` during play. The client tracks revisions by object identity. An [unchanged response](http-api.md#polling-invocations) returns that object. Copies and new clients force full reads. Replace reports atomically.
- Poll at most once every three seconds while observing an unfinished AI game, including during inference and ordinary Pause. Refresh after each confirmed turn outcome. Stop polling on command uncertainty, terminal state, departure or access loss. Use the [completion refresh](../architecture/browser.md#8-completion-replay-and-rematch) for a terminal outcome.
- Serialize reads. A manual refresh during a poll can use its replacement report. For a queued refresh after an unchanged poll, issue one full read. On malformed data or invalid revision, retain the last good display and require a full read. Cancel queued reads on departure or revision change.
- After a transient read failure, keep the last good report and wait for the next eligible poll or explicit refresh. Network errors and 429 alone preserve the revision. Honor [backoff](#deadlines-and-rate-limits) for polls and refreshes. A telemetry failure never retries a turn.
- Attempts can change at the same game version. Reject older reports. If a report leads the board, refresh the snapshot unless [turn uncertainty](#lost-ai-turn-response) blocks reads. Apply a [pause reason](http-api.md#pause-reason) only to its paused revision.

Import position types, board helpers and telemetry functions from [`@neurochess/client/presentation`](../../packages/client/src/presentation.ts). Follow [measurement and cost rules](../architecture/providers.md#telemetry-and-cost).

- `acceptedAttempt(report, ply)` matches `acceptedMovePly` for commentary, tokens and `timing.inferenceMs`. Exclude catalog time. Never substitute `durationMs` or sum cumulative `turnElapsedMs`. Render model text as untrusted input.
- When a report matches the accepted game ID and version, store `snapshot.moves.length` with it as `coveredMoveCount`. Keep the previous pair on display until both match. If the snapshot advances past a pending report, discard it and refresh. Never infer coverage from the version number or the last recorded AI turn.
- Keep that count with the last good report as the board advances. Pass `operationalTotals(details, report, coveredMoveCount, color)` for a seat and omit `color` for game totals. Both include turns without accepted moves. Distinguish unknowns from zero and mark partial totals.
- Mark later AI moves [pending](../interaction.md#statistics-and-events) until covered. Only then use `moveCost(report, ply)`, which includes invalid attempts and treats an absent turn as `missing_history`.

## Replay, history and analysis

- **Replay.** Read `games.replay(gameId)` for completed or aborted games without a controller or key. Check the archive against the accepted terminal snapshot before enabling [replay navigation](../interaction.md#replay). Match `games.pgn(gameId)` to the accepted game, version and archive. Export canonical PGN unchanged, including `*` for an abort.
- **Account history.** Use `history.list({ limit: 20 })`, passing each non-null `nextCursor` unchanged. Confirm `history.deleteGame(gameId)` or `history.clear()` under [shared retention](../product.md#shared-room-retention).
- **Analysis.** Only accounts persist their own [verified samples](../architecture/analysis.md#private-persistence-and-replacement). Page through `analysis.read(gameId, cursor)`. Call `analysis.write(gameId, samples)` with 1–32 distinct plies and use the [retained rows](http-api.md#private-analysis-api).
