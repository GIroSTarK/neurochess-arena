# Product specification

This guide defines MVP behavior and permissions. See the [roadmap](roadmap.md) for delivery status, the [interaction contract](interaction.md) for controls and the [design system](design-system.md) for layout.

## Vision

Neurochess Arena lets people watch two language models play chess and compare their moves, commentary, speed, token usage and estimated cost. AI enthusiasts are the primary audience, alongside chess players and developers evaluating models. Keep comparisons fair under the same [model input rules](#model-input).

## MVP non-goals

- Ratings, ranked matchmaking, tournaments, chat, social features, payments and subscriptions
- Public live spectators, custom model prompts or personalities
- Chess clocks, provider-response time controls, arbitrary starting FENs and chess variants

## Roles

Guests and registered users can watch two models play, play against AI, join by invitation and [recover a game](#recovery-by-mode). Both roles have the same [unfinished-game limit](#game-lifecycle).

| Access         | Guest                                                                | Registered user                                        |
| -------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| AI credentials | Session-only keys                                                    | Session-only keys or explicitly saved encrypted keys   |
| Private rooms  | Join by invitation                                                   | Create and invite, or join                             |
| History        | Temporary access through the original guest session, no history list | Private history, individual deletion and Clear history |
| Profile        | None                                                                 | Unique username, avatar and account deletion           |

## Game modes

The three public modes are AI versus AI, AI versus human and private human versus human. Only authorized owners and participants can access a game or replay. The [development Sandbox](#development-sandbox) is separate.

### AI versus AI

The flagship mode starts from the standard position. Configure White and Black independently with a provider, a model from its current catalog, supported parameters and a [credential source](#saved-credential-use-and-revocation). Both colors may use the same provider and model.

The observer can pause, resume, request [one AI turn while paused](#game-lifecycle) or stop. Only this mode offers [adjustable pacing](interaction.md#delay-between-moves) between automatic turns.

### AI versus human

Choose a color and configure the opposing AI as above. White opens. The AI responds as soon as eligible, without an artificial delay. The human can move only on their turn and resign their own color even off-turn or paused.

Pause, Resume and Stop work on either turn. Next move requires a paused AI turn. The [rules engine](#source-of-truth) validates every move.

### Controlling tab

In both AI modes, closing the controlling tab stops background play. Hiding it keeps the same visit. An outstanding turn may finish, but no new AI turn may start while hidden. Hiding the tab during a human turn does not itself trigger Pause. If the [controller lease](architecture/games.md#ai-controller-presence-and-recovery) expires, the server pauses active play and normal recovery rules apply.

If the tab becomes visible before the next automatic AI turn is due, play continues on schedule while control remains valid. If the turn falls due while hidden, [pause once](architecture/browser.md#ai-game-session) instead of requesting the move. Keep keys and details. After a confirmed pause, require explicit Resume or eligible Next move.

### Human versus human

A verified account with a completed profile chooses a color and creates a private room. The other player joins by [invitation](#invitations-and-entry) using a verified, onboarded account or an explicitly bootstrapped guest session. There is no public directory or matchmaking.

#### Room lifecycle and permissions

In the [room view](reference/http-api.md#private-room-http-api), check `room.snapshot.state` first. A `completed` or `aborted` game is [terminal](interaction.md#private-room-interaction). `room.state` records admission and stays `waiting` or `joined` after play ends. A room closed before Join is still `waiting` with an `aborted` game. Gate each room command on the viewer's [synchronized capabilities](architecture/browser.md#private-rooms).

| Situation                               | Game state                        | Permitted actions                                                                                                       | Occupied slots |
| --------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------- |
| Waiting                                 | `paused` at the standard position | Owner can replace or revoke the invitation or close. One eligible opponent can join.                                    | Owner          |
| Joined                                  | `active`                          | Move on your own turn or resign your own color, even off-turn. Only the owner can close.                                | Both players   |
| Finished by chess result or resignation | `completed`                       | [Retained participants](#shared-room-retention) can read, replay and export PGN. Each account controls its own history. | None           |
| Closed or stopped by account deletion   | `aborted` with result `*`         | Same retained access as a completed game, including a waiting room closed by its owner.                                 | None           |

- **Join.** In one transaction, consume the invitation, assign the opposite color, reserve the second slot and activate the game. White moves first. An identity cannot occupy both seats, even through a second cookie. Competing joins admit one player with no partial changes for the loser.
- **Disconnect or restart.** Preserve lifecycle, seats and slots. Reconnect without a deadline or forfeiture and synchronize before acting. A connected player keeps ordinary permissions while the opponent is offline. Expiry still ends access. Seat replacement and ownership transfer are unavailable.
- **End.** Closing requires confirmation. [Account deletion](#shared-room-retention) is the only system exception to owner-only closure. Waiting owners cannot resign. Rooms have no Pause, Resume, AI control or provider credentials.

[Create and Join retries](reference/frontend-integration.md#game-commands) can recover only the original room or seat for the same identity while access remains. Expiry of the [creation operation](architecture/rooms.md#shared-room-persistence-and-access) leaves the waiting room and invitation intact. A new room requires fresh explicit action.

#### Invitations and entry

An [unguessable link or code](architecture/rooms.md#room-transport-and-browser-entry) admits one opponent. It reveals only **joinable** or **unavailable** before admission. No game ID, participant data, board, history, replay or spectator access. Opening a link is read-only. Joining and guest bootstrap require explicit action.

Only the waiting owner can [replace or revoke the invitation](interaction.md#invitation-sharing). A lost code cannot be read back. Revocation preserves the room and slot. Replacement, admission, closure and account deletion invalidate the old code. There is no separate invitation deadline.

Follow [room entry](reference/browser.md#arena-entry-data) and [private data handling](architecture/browser.md#private-data) for both links and pasted codes. Send codes to the API only in resolution or Join POST bodies. Never include them in referrers or auth returns. Clear on successful Join, departure, identity change or `pagehide`. Leaving for sign-in or onboarding requires reopening the link or pasting the code again. Warn before departure.

### Development Sandbox

The [Sandbox](architecture/games.md#local-development-sandbox) is restricted to development and tests. One guest controls both colors in a separate unfinished-game slot, even with an account session. Public games and Sandbox never block or recover each other.

- Only explicit Start bootstraps a guest. Confirm Abort and resignation. Either color can resign while paused or off-turn.
- Pause and Resume preserve position, history and draw counters. Terminal replay and PGN remain private until guest expiry. New game preserves the previous record and URL.

The [decision about the Sandbox screen](roadmap.md#phase-6--frontend-redesign) leaves its API and slot limit unchanged. If included, follow the [Sandbox walkthrough](reference/browser.md#sandbox-ui).

## Live game experience

All three public modes show players and colors, the interactive board, move history, turn, game state and [Stockfish evaluation](#stockfish-analysis) with its graph. Human rooms show connection and presence. Model information appears only in AI games.

For each AI seat show the provider and model, optional move commentary, response latency, reported input, output and total tokens, and estimated move and cumulative cost. Keep attempts, provider interruptions and retry state inspectable. Apply the [measurement rules](architecture/providers.md#display-and-totals) when data is incomplete. See [game screens](interaction.md#game-screens) for the controls and views by mode.

## Post-game experience

For completed and aborted games in all three public modes, offer private [move-by-move replay](interaction.md#replay), result, termination reason, Stockfish graph and PGN copy or download. Replay navigates the recorded moves without changing game state.

In AI games, reconstruct each model's latest commentary as of the selected move. Never reveal commentary from later moves. Per-move measurements follow the selection. Game and seat totals stay fixed. Replay requires neither provider credentials nor a controller.

### AI rematch

After a completed or stopped AI game, **Set up a rematch** opens a one-use draft for the current identity in page memory. Carry over the mode, colors, providers, model IDs and advanced settings. Never copy keys, saved credential selections, discovery results, moves or commentary. **Start with different settings** opens a fresh setup.

Choose a credential and reload the model catalog for each AI seat. A missing or unsupported model requires a new selection. If a setting is no longer supported or outside its valid range, require an explicit choice or correction before Start. Either setup path respects the [unfinished-game limit](#game-lifecycle). Only an explicit Start creates a new game at the standard initial position. The previous result stays private and unchanged.

### Stockfish analysis

All three public modes evaluate the initial position and every accepted move asynchronously during play and replay. Prioritize the displayed position and backfill missing positions while visible. Slow, unavailable or unsaved analysis never delays play or changes results. Retrying analysis is independent of game recovery and AI requests.

Show scores and graphs only. Exclude principal variations, best-move hints and coaching. Follow the [score, depth, profile and gap rules](interaction.md#stockfish-analysis).

Each account automatically retains its own [verified samples](architecture/analysis.md#private-persistence-and-replacement) for accessible games. Room participants may see different scores and never receive each other's samples. Removing a participant’s retained room access deletes only their samples. Physical account or game deletion removes the associated samples, subject to the [limits of deletion](#private-history-and-deletion).

Guest and Sandbox analysis stays in page memory. Reloading may recompute samples. Signing in never transfers them. See [ADR-0019](decisions/0019-browser-analysis-and-private-samples.md) and the [worker contract](architecture/analysis.md#stockfish-worker).

## Game lifecycle

Each account or guest session may have one `active` or `paused` game across public modes, including an AI match with no human seat. [Rooms](#room-lifecycle-and-permissions) reserve slots for seated participants regardless of connection. Every terminal transition releases all occupied slots atomically.

AI games and Sandbox start from the standard position. The [engine](architecture/games.md#deterministic-domain-and-core-contracts) begins in `configuring`. Start creates an `active` game.

| From                 | To          | Trigger                                                                                                |
| -------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| `active`             | `paused`    | Pause or recovery. AI games also pause for [recoverable failures](#failure-policy) or controller loss. |
| `paused`             | `active`    | Explicit Resume                                                                                        |
| `paused`             | `paused`    | AI recovery revokes the old controller. A nonterminal Next move leaves play paused.                    |
| `active` or `paused` | `completed` | Terminal chess move, human resignation or model technical loss where permitted                         |
| `active` or `paused` | `aborted`   | Confirmed Stop or Abort                                                                                |

**Next move** authorizes one AI turn while paused. The game accepts at most one move. A [provider interruption or invalid settings](#failure-policy) can leave it paused at the same ply. A terminal outcome ends play.

Terminal games reject further play. Keep the specific termination reason for checkmate, draw type, resignation, technical loss or abort.

## Navigation and guest access

Arena opens at `/`. The same [private game URL](reference/browser.md#browser-routes) covers live play, recovery and replay. A UUID or link alone grants no access. Follow the [browser rules](reference/browser.md#arena-entry-data) for navigation, invalid targets and mode mismatches.

In-app navigation keeps the document open. Leaving play immediately stops control and clears page-owned keys, even while the destination loads. Cancelled departure requires explicit recovery. [Confirmed Start](architecture/browser.md#start-handoff) preserves the controller and keys.

Production guest access has a sliding 24-hour expiry. Apply [shared-room cleanup](#shared-room-retention) when guest access ends. Retention of expired solo guest records remains [open](#open-product-decisions).

### Recovery by mode

Opening an authorized game URL first reads the accepted state. The same private URL format covers AI games and human rooms. Use the returned mode to choose the recovery flow. Discovery and sign-in alone never change play.

| Unfinished game     | On reload or return                                                                          | How play continues                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| AI versus AI        | Pause explicitly, even when already paused, to revoke the old controller.                    | Choose credentials for both seats. Resume or Next move explicitly claims control.                                     |
| AI versus human     | Apply the same controller recovery, including on the human turn.                             | Choose the AI seat's credential. Resume on either turn. Next move is available only on the AI turn.                   |
| Private human room  | Synchronize the waiting or joined room over an authorized WebSocket. Preserve its lifecycle. | After synchronization, use the viewer's current permissions. No Pause, Resume, AI controller or provider key applies. |
| Development Sandbox | Pause an active game. An already paused game needs no write.                                 | Resume explicitly with the original guest identity.                                                                   |

For either AI mode, re-enter session-only keys or explicitly choose saved credentials after a reload. A normal pause in the same view retains available keys. Completed and aborted games open in [private replay](#post-game-experience) without a controller or provider credentials.

## Chess and AI behavior

### Source of truth

A deterministic chess rules engine owns the position, legal move generation, and result detection. The MVP uses standard chess move legality, including castling, en passant, and all promotion choices. It supports checkmate, stalemate, insufficient material, human resignation, and the automatic draw policy below.

AI models cannot resign in the MVP.

### Automatic draw policy

All modes and Sandbox use automatic draws without claims or offers. Check for these outcomes before the next turn, in order.

1. Checkmate, including on a draw threshold.
2. Stalemate.
3. Insufficient material.
4. Threefold repetition. Count the initial position and all later positions, even nonconsecutive occurrences. Compare side to move, placement, castling rights and legal en passant availability.
5. Fifty-move rule. Count 100 consecutive half-moves (50 moves per side) without a pawn move or capture. Either resets the counter.

Draws end play with `completed`, `1/2-1/2` and the specific reason. Pause, recovery and replay preserve history and counters. Arena applies the earlier claim thresholds automatically. [FIDE article 9](https://handbook.fide.com/chapter/e012023) distinguishes claims at three repetitions or 50 moves from automatic draws at five repetitions or 75 moves.

### Model input

Supply the same context fields to each model on its turn. Include current FEN, complete PGN, side to move, legal moves and the standard response instruction. Exclude Stockfish output, opponent commentary and the opponent's provider and model identity.

### Model output

A model must choose one of the supplied legal moves. It may include a short explanation.

```json
{
  "move": "e2e4",
  "commentary": "Controls the center and opens development lines."
}
```

Validate `move` in UCI against the legal list before applying it. Missing `commentary` leaves a legal move valid. [Commentary](interaction.md#commentary) explains the move to viewers. Never expose hidden reasoning.

### Failure policy

| Outcome                                                                          | Effect on the game                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Malformed move JSON, unknown or illegal move, refusal or truncation              | The API retries up to twice per logical turn. The third invalid output is a technical loss for that model.                                                                                                                           |
| Provider, network, authentication, quota or timeout failure confirmed by the API | Pause for user-directed retry. Preserve the invalid-output count without incrementing it.                                                                                                                                            |
| Unsupported saved settings (`invalid_parameters`)                                | Pause before inference. No invalid output. Changing immutable settings requires a new game.                                                                                                                                          |
| Lost AI turn or Step response                                                    | The outcome is unknown. A charge may already have occurred. Never repeat that inference. Require [explicit synchronization and pause](reference/frontend-integration.md#lost-ai-turn-response) before continuing an unfinished game. |

Show [attempts, retries and terminal reasons](interaction.md#game-state-and-recovery) separately. Follow the [confirmed AI pause controls](interaction.md#confirmed-ai-pauses) before continuing.

## Accounts and access

### Email/password lifecycle

Require 12–128 characters when setting a password at registration or reset. Accept 1–128 characters in the [sign-in request](../packages/contracts/src/auth.ts). Allow spaces and Unicode without composition rules. Username onboarding happens separately. Sign-in requires verified email. Neither registration nor verification creates a session.

- Verification and reset links expire after one hour. Reusing a valid verification link is idempotent.
- A reset works once, even under concurrent submission. Success revokes all sessions and requires explicit sign-in with the new password. Unverified accounts still need verification.
- Registration, resend and reset initiation acknowledge receipt without disclosing eligibility or delivery. Return the same acknowledgement regardless of delivery outcome, without waiting for SMTP. Report delivery failures internally without account details or secrets. Validation, origin, rate limits and service errors still apply.
- If registration mail is missing, the account may already exist. Wait a minute before explicitly requesting another link. Sign-in never sends mail automatically. Sign-out revokes the current session.

### Identity changes and account linking

A valid account takes precedence on account-aware routes. Guest games, seats and slots stay with the original guest session. Explain this before sign-in. A failed or expired account operation requires sign-in or explicit guest continuation. Never silently fall back to a guest.

Sign-in, sign-out, switching accounts and expiry end the old [identity lifetime](architecture/browser.md#identity-lifetimes). Cancel obsolete work, clear private state and keys, and ignore late responses. Sign-in never starts play or replaces [recovery](#recovery-by-mode).

Never merge accounts by email, even a verified one. Direct conflicts to the existing sign-in method or password recovery without granting access. Linking remains unavailable until a signed-in user can deliberately prove control of both methods with fresh evidence.

### Google and GitHub sign-in

Require a valid email currently verified by the provider. GitHub's email API must verify the selected address even if the public profile hides it. Missing, malformed or unverified email creates no account or session. Correct it at the provider or use the existing sign-in method.

Identify returning users by immutable Google subject or GitHub user ID. A change to the provider email leaves the local email, profile and account bindings intact. Cancelled consent, invalid or expired callbacks and provider failures require a new explicit sign-in attempt.

Password recovery only resets an existing password method. OAuth-only accounts receive the same generic acknowledgement and gain no password.

### Usernames and avatars

Before account gameplay, require users of every sign-in method to choose a username. Never derive it from email or a provider name.

- Trim surrounding whitespace. Require 3–24 ASCII letters, digits or underscores. Reject other characters without transliteration. Preserve display case and enforce lowercase uniqueness in the database.
- Reserve the normalized names `admin`, `administrator`, `api`, `arena`, `auth`, `guest`, `help`, `login`, `logout`, `moderator`, `neurochess`, `root`, `security`, `support`, `system`, and `www`.
- Apply the same rules to edits. A successful atomic change releases the old name. Failure preserves it. Ownership and seats use immutable account IDs. No cooldown or old-name redirect is required.
- Default to initials. Accept only validated HTTPS avatars from allowed Google or GitHub provider hosts. Treat metadata as untrusted. Respect removal on later sign-ins. Defer uploads, arbitrary URLs and API-side image fetching.

### Private history and deletion

History lists completed and aborted account games across all three public modes, newest first. Include result, state and private replay. Offer unfinished games separately for recovery. Exclude Sandbox and guest records.

| Confirmed action | Scope                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Delete game      | Remove one terminal solo game and its dependent records, or only the requester's [shared access](#shared-room-retention). Repeating is safe. Missing and out-of-scope IDs give the same success. |
| Clear history    | Apply the same rule to all terminal games across every page at the [serialized boundary](architecture/rooms.md#shared-room-write-order). Each explicit repeat takes a new boundary.              |
| Delete account   | Atomically remove profile, credentials, all owned solo games including unfinished ones, dependent records, all sessions, login methods and recovery records. Apply shared retention separately.  |

History actions preserve unfinished games, credentials, profiles, separate guest records and other accounts' access. A clear includes solo games finished before the account lock and rooms finished by either participant before the shared-room and account locks. Later completions remain visible.

Account deletion is available before onboarding. Require sign-in within the last five minutes for every method. Session renewal does not count. Otherwise [sign in again, return to Account and confirm](interaction.md#authentication-and-profile). The account lock blocks new commands, controller renewal, retries and late outcomes. Already dispatched requests and charges cannot be undone. Guest games and other accounts remain separate.

Clear browser secrets and private data when account deletion starts. Only an acknowledgement confirms deletion. If acknowledgement fails or is lost, show the outcome as unconfirmed. A missing session alone cannot prove deletion. Never retry deletion automatically. Follow [status checks and retry rules](reference/frontend-integration.md#other-operations) and [confirmation behavior](interaction.md#history-and-deletion).

Old cookies cannot repeat account deletion or regain access. A new registration is a new identity even with the same email. Verification links remain bound to the original account. Deleting live records cannot erase earlier backups. [Reconcile restored data](architecture/identity-and-credentials.md#reconciling-restored-data) before reopening access.

#### Shared-room retention

Each seated account receives its own retained access. Guests keep temporary access through the original unexpired session, without a history list. Only the owner manages invitations and closure. Either participant may retain a terminal game independently.

- **Remove a history entry.** Revoke that account's history, direct reads, replay, PGN and private analysis. An entitled opponent keeps their access and sees the living account's current username. Ownership, seat, old invitation, repeated Join or new registration cannot restore access.
- **Delete either account.** Include previously hidden rooms. Abort unfinished rooms with `*` and free the slots. Preserve results committed first. Remove all identifying bindings, name and avatar copies, without a deleted UUID tombstone. Retained games show **Deleted player** and preserve moves, colors, result and identity-free PGN. An ownerless room is always terminal.
- **Expire a guest.** Immediately deny reads, commands, subscriptions, replay and PGN. Lost cookies, sign-in and guest replacement never transfer access. An unfinished room stays open with its slots occupied until an authorized ending.

With no guest binding, physically delete a terminal game and dependents in the transaction removing the last account entitlement. This covers deletion of a waiting owner and concurrent deletion of both accounts.

For guest-bound terminal games, [cleanup](architecture/rooms.md#shared-room-write-order) runs after commit, periodically and at startup. Synchronize with renewal. Delete once no account entitlement or valid guest remains, without a grace period. Downtime delays cleanup only.

A consistent read already in progress may finish. Stop protected delivery on loss of access, deny subsequent reads and evict acknowledged deletions from the requesting browser. Copies already delivered, including downloaded PGNs, cannot be recalled.

## Saved credential use and revocation

Accounts explicitly choose a saved credential for each AI seat or use a session-only key. A saved reference grants no account, game, seat, or controller authority and is never automatically selected by provider. Saving a key never bypasses [explicit recovery](#recovery-by-mode) or enables background play.

Revoking or clearing a saved credential prevents future authorized provider dispatches, including discovery pagination and invalid-output retries. A new save under the same ID cannot replace the credential selected for a reserved AI turn, even if the key text is identical. If the API detects a missing or replaced record at the next dispatch check, it pauses the game and requires explicit continuation. If the [browser detects the change first](architecture/browser.md#ai-game-session), the game can still be active.

An already-dispatched result may complete if its account session, game revision, and controller remain authorized. Revocation cannot undo an upstream request or its charge. Missing, revoked, undecryptable, or provider-rejected credentials cause a recoverable provider-auth failure. Invalid output already received still counts under the [failure policy](#failure-policy). Stop, session revocation, and controller loss retain their existing outcome fences.

## Localization and responsive design

Ship English first and [localize all copy](interaction.md#localization-and-copy) from the outset. Design for desktop first and keep every flow, board and control accessible on smartphones. Leave room for future locales and time controls beyond the MVP.

## MVP acceptance criteria

All eight criteria are required for release.

1. All three game modes work end to end on the [supported desktop and mobile browsers](reference/testing.md#supported-browsers-and-version-policy).
2. OpenAI, Anthropic, Google, and OpenRouter can list models and complete legal turns through a shared provider contract.
3. AI-versus-AI supports independent White and Black configuration and all live controls.
4. Authentication, private rooms, invitation joining, reconnection, and private history work as specified.
5. Replay, Stockfish analysis and PGN export work for saved games, with telemetry for AI games.
6. Session-only and saved API keys meet the security rules in [ADR-0004](decisions/0004-bring-your-own-key-security.md).
7. Automated tests cover the critical chess, provider, authorization, persistence, and realtime flows.
8. The application has a polished, coherent, accessible UI and no known release-blocking defects.

Verify all eight criteria for the same candidate during [release acceptance](reference/testing.md#release-acceptance).

## Open product decisions

- Physical retention and automatic purging of expired solo guest records
- Whether to extend the shared capability descriptor to express conditional parameter dependencies. Current discovery, capability annotations, and conservative parameter filtering follow the [provider boundary](architecture/providers.md#ai-provider-boundary); a universal fixed provider/model matrix is not required.
