# Interaction contract

This guide defines user actions, feedback, recovery, keyboard play, copy and accessibility. The [product specification](product.md) owns permissions, the [design system](design-system.md) owns appearance and the [architecture](architecture.md) follows the [accepted decisions](decisions/README.md).

Labels are part of the contract. When one changes, update the localized catalog and tests that use its accessible name together.

- **Screens and controls.** [Navigation](#navigation-and-layout-changes) · [Game screens](#game-screens) · [AI setup](#ai-setup) · [Controls](#control-behavior) · [Command focus](#focus-during-commands)
- **Play and replay.** [Arena components](#arena-components) · [Board and keyboard](#board) · [Replay](#replay) · [Stockfish](#stockfish-analysis) · [Private rooms](#private-room-interaction)
- **Recovery.** [Game state](#game-state-and-recovery) · [Confirmed AI pauses](#confirmed-ai-pauses) · [Restore keys](#credential-and-telemetry-rules) · [Invitation entry](#invitation-entry)
- **Accounts.** [Authentication and profile](#authentication-and-profile) · [Saved keys](#saved-keys) · [History and deletion](#history-and-deletion)
- **Review.** [Localization and copy](#localization-and-copy) · [Accessibility and acceptance](#accessibility-and-acceptance) · [Validation limits](#validation-limits)

## Navigation and layout changes

Use one named button for the knight and wordmark at every width. Keep its accessible name when the wordmark is hidden. Expose `aria-expanded` and open [navigation](design-system.md#navigation) with Enter or Space. Use a labeled navigation landmark with ordinary links.

Focus the first link on open. Tab and Shift+Tab follow reading order. Close the popover when focus leaves it without moving focus back. In the modal sheet, [contain focus](#control-behavior) and provide a close button. Escape or explicit dismissal returns focus to the trigger or its replacement. After following a link, use [page navigation focus](architecture/browser.md#navigation-and-errors).

Offer Arena, Private rooms, History and account access. Mark the current destination with `aria-current`. AI games belong to Arena and human games to Private rooms. Guests see **Guest session** and **Sign in**. Signed-in users get links to [Account](reference/browser.md#account-ui) for profile and sign-out and to [Provider keys](reference/browser.md#credential-ui).

The [header](design-system.md#navigation) shows session status outside play and game status during play. Keep identity, activity, lifecycle and connection distinct. While identity is unknown, keep the header neutral and offer an Account link without assuming a guest or signed-in session. On [unmatched routes](architecture/browser.md#route-tree-and-reads), keep navigation, theme and supported full-screen controls available without observing identity or showing private status.

- **Theme.** Name the action **Switch to light theme** or **Switch to dark theme**. Follow the [document lifetime](architecture/browser.md#state-ownership) across navigation, sign-in and reload. Keep the board colors fixed.
- **Full screen.** Offer **Enter full screen** only when native full screen is available. Expand the entire app, including navigation, board, details and controls. Use **Exit full screen** or Escape to leave. Reflect the browser's actual state, including after a rejected request or browser-initiated exit.
- **Footer.** Follow the [legal and source links](reference/browser.md#static-legal-pages). Open them in a separate tab to keep the current game intact.

Preserve the position, orientation, keyboard square, pending promotion, panels, dialogs and entered values through rotation, resizing, zoom, theme and full-screen changes. Never focus a hidden control or start data work on reflow. Allow vertical scrolling to keep essential actions reachable.

## Game screens

| Mode               | Game details, live and replay    | Live controls                                             |
| ------------------ | -------------------------------- | --------------------------------------------------------- |
| AI versus AI       | Commentary, Moves, Statistics    | Pause/Resume, Next move, Stop, Delay between moves        |
| AI versus human    | Commentary, Moves, Statistics    | Pause/Resume, Next move, Stop, Resign for the human color |
| Private human room | Moves alone, without a tab strip | [Room actions](#private-room-interaction)                 |

Open on **Moves**. Preserve the chosen view through refreshes of game data, completion and replay navigation. Keep [Stockfish](#stockfish-analysis) visible below the details in every mode. In AI games, open [Events](#statistics-and-events) within **Statistics**.

Keep primary game controls near the board, reachable before secondary tools at every text size. Follow [action permissions](architecture/browser.md#ai-game-session). Confirm Stop and self-resignation separately. Never offer AI resignation. Board flip, keyboard help and speed changes never resume play.

### AI setup

Fresh setup opens in AI versus AI with no provider or model selected. In AI versus human, offer a color choice defaulting to White for the human and one AI configuration for the opposite color. A [rematch draft](product.md#ai-rematch) supplies its own mode, colors, providers, pending models and settings.

Show White before Black. Keep each seat's provider, credential, model discovery and model together. **Advanced** starts collapsed and contains only that seat’s model settings. Omit a separate match options menu.

- Keep seat forms mounted across layout changes. When a seat becomes human, cancel its discovery and clear only that seat’s AI fields, credential selection or tab key, and model list. Dropping a local selection never revokes a saved key. Switching back requires fresh selection and discovery.
- If a completed seat collapses, mask its key, show color and model, and allow reopening. Expand automatically when its validation blocks Start.
- Give each key field its [lifetime hint](#credential-and-telemetry-rules). Show guest saving guidance once.
- When the provider changes, clear that seat’s tab key from the field and memory, clear its saved key selection and uncheck **Save this key to my account**. Require a fresh entry or selection even when switching back. Leave the other seat and all saved keys intact.
- After a provider, key or source change, [discard the affected catalog and dependent choices](architecture/browser.md#1-start-with-two-keys). Require **Load models** again before Start. Discovery never selects a model automatically. For a rematch, validate the draft choice against the fresh catalog.
- Use the catalog's [move-generation capability](architecture/providers.md#ai-provider-boundary). List selectable models first, including those with unknown capability. Show unsupported models last as unavailable and prevent selection. Preserve catalog order within each group, including in search results. For unknown capability, warn that move generation may fail and omit all optional parameters.
- On model change, keep compatible [parameters](product.md#model-parameters). Identify each unsupported or out-of-range choice and require removal or correction before Start. Omit unset fields and leave defaults to the provider or adapter, including [Anthropic's required output limit](reference/providers.md#anthropic-adapter).

### Delay between moves

Only AI versus AI offers **Delay between moves**. Choose **0.5, 1.5 or 5 seconds** during setup and change it during play. Default to **1.5 seconds**. Carry the selection through Start and ordinary Pause. Reload resets it.

Measure the delay from the last accepted move to the next automatic AI request. Changing it during a wait recalculates the remaining time from that same move. If already due, send one request as soon as [eligible](architecture/browser.md#ai-game-session). Never restart an in-flight request. The delay never sets a chess clock or provider deadline. AI versus human adds no wait. [Replay](#replay) uses its own timer.

## Arena components

### Players and moves

- **Players.** Show White or Black, activity, and either the human name with optional avatar or the provider and model as text. Use only the viewer’s own [profile avatar](product.md#usernames-and-avatars). [Room data](architecture/rooms.md#shared-room-persistence-and-access) excludes opponent avatars. Keep seats equally prominent even with identical models. If a name is shortened, expose the complete identity through a seat-labeled control usable by keyboard, touch and pointer.
- **Moves.** List move number, White SAN and Black SAN. Mark the current or selected move. Scroll long lists locally and respect readers inspecting earlier rows. Keep UCI for commands.
- **Updates.** Keep controls, status and the move list steady as commentary, measurements or guidance arrive. Reserve space for localized feedback without duplicating controls. Errors may expand. Completion may change layout.

### Commentary

Use the latest accepted ply during live play and the selected ply during replay. For **each AI seat**, find its last move at or before that ply. Show two equally prominent entries for AI versus AI and one for AI versus human.

For example, after `1. e4 e5 2. Nf3 Nc6`, selecting `2. Nf3` shows the comments for White’s `Nf3` and Black’s `e5`. The comment for `Nc6` appears only when replay reaches that move.

- Label each entry with color, model and its own move. Match commentary and measurements to that exact move. Never fill a pending or missing entry with an earlier response.
- Distinguish the initial position, a seat that has yet to move, a human move and pending data. A human move has no model commentary. Keep the AI's last entry tied to its own move.
- Show **No commentary provided** when the accepted call has none. Render explanations as untrusted text. Keep them separate from Stockfish and never present them as hidden reasoning.
- Open long text in a [dialog](#control-behavior). Keep the original move and text fixed through continued play and resizing.

### Statistics and Events

**Statistics** compares seat and game totals. Keep latency, reported input, output and total tokens, and estimated cost visible even when **Events** is closed. Human seats have no AI metrics. Per-move details follow the selected ply. Apply [measurement and cost accounting](architecture/providers.md#display-and-totals).

- Show accepted-call latency and reported tokens, plus the estimated cost of all attempts for that move. Latency measures elapsed response time.
- Label estimates **Estimated cost** or **Est. cost** in USD. For missing usage or pricing show **Unavailable**, its cause where known, coverage and any known subtotal. Preserve reported zero and available per-move data.
- Open **Events** for [individual calls](architecture/games.md#ai-failure-policy-and-invocation-records) grouped by logical turn. Include failed and discarded calls and turns without an accepted move. Show [attempt counts](#game-state-and-recovery), outcome, safe failure reason and retries. Take the terminal reason from the snapshot. Pause, Resume and controller recovery are live feedback only.

Keep the last successful report and its [history boundary](reference/frontend-integration.md#telemetry-and-cost) during background checks. Mark new moves pending and label stale records, failures and explicit refreshes in Statistics and Events. A change of access or departure clears affected private data.

## Stockfish analysis

Follow [product scope](product.md#stockfish-analysis). Keep the graph, **Stockfish evaluation**, favored side and current analysis state visible independently of the selected panel. Identify scores as computed in the browser. Never suggest a move or represent evaluation as a win probability or game result.

- Express centipawns in pawn units. Show the exact score in text even outside the [graph range](design-system.md#live-play-and-replay). Positive favors White and negative favors Black regardless of orientation. Label zero centipawns **Equal**. Name the benefiting side and moves to mate. Verified distance zero means checkmate.
- Mark the move axis, neutral baseline and selected ply. Leave unknown samples as gaps. Give mate its own marker. Describe gaps, mate and mixed profiles in an accessible text or table alternative. Keep its [replay selection](#replay) synchronized with the graph without taking focus. Allow selection of every ply in replay, including gaps. For a gap, explain why the score is pending, suspended or unavailable.
- Identify incomplete backfill, earlier [profiles](architecture/analysis.md#engine-and-analysis-profile), pending work and unsaved samples. Never borrow an earlier score. Engine, profile and achieved depth may use a disclosure. Keep warnings, **Not saved** and applicable Retry visible when closed.
- Explain suspension until the page is visible. Give a concise unavailable reason and a distinct Retry for engine or save failures. Preserve gameplay recovery controls. Link attribution to the distributed license and source.

## Control behavior

Use persistent labels. Keep targets stable on hover, press and loading. Give touch users the same actions. Keep focus visible around the entire target, distinct from selection and validation.

| State    | Behavior                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disabled | Use `aria-disabled` for unavailable actions. Keep them focusable, visibly disabled and readable. Reject activation, including held keys. Explain the prerequisite nearby. |
| Loading  | Reserve space, keep the label, show activity, prevent duplicate submissions and announce completion once. Avoid fabricated provider progress or countdowns.               |
| Empty    | Identify what is missing and the next action. Distinguish empty results from loading or failure.                                                                          |
| Error    | Pair a safe cause with recovery. Preserve non-secret fields. Connect errors and hints to the input.                                                                       |

| Control          | Interaction                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button           | One primary action per region. Icon buttons require an accessible name and a tooltip. A conventional dialog close icon needs only the name.                               |
| Field            | Keep the label visible with or without a placeholder. Validate on submit or completed interaction.                                                                        |
| Secret field     | Mask by default and after clearing. Disable reveal when empty. Reveal only the current input. Explain persistence and never show saved plaintext. Use synthetic examples. |
| Model combobox   | Search backend results within the selected provider. Overlay results within the viewport. Arrows scroll, Enter selects, Escape closes. Keep full identifiers available.   |
| Parameters       | Show only supported fields and server bounds or options. Reconcile dependencies on model change.                                                                          |
| Checkbox / radio | Space toggles a checkbox. Arrows select within a radio group.                                                                                                             |
| Tabs             | One tab stop. Arrows move focus. Enter or Space activates. Preserve local panel state.                                                                                    |
| Status           | Pair a label with an icon or shape. Explain activity in text.                                                                                                             |
| Banner           | Give cause, consequence and recovery. Persist while action is needed. Announce changes once. Keep provider errors beside game controls.                                   |
| Dialog / sheet   | Move focus inside, contain it, support Escape and restore focus to the trigger or its replacement. Destructive confirmations start on Cancel.                             |
| Tooltip          | Show on hover and focus. Keep essential instructions and disabled-state explanations available on touch.                                                                  |
| Table            | Use semantic headers. Provide a labeled local scroll area only when reflow fails.                                                                                         |

Let controls grow and long labels, names and model identifiers wrap. Keep the focused field, recovery actions and dialog buttons reachable above mobile keyboards.

## Keyboard and chess interaction

### Board

Use the [accessible grid pattern](https://www.w3.org/WAI/ARIA/apg/patterns/grid/) for all 64 squares of the 8×8 board. Keep one square in the page tab order. Start with White at the bottom for observation and the human's own color at the bottom for play. Use e1 as the initial tab stop with White nearest or e8 with Black nearest. **Flip board** changes presentation only and preserves the active algebraic square. **Keyboard help** explains the controls below.

Distinguish selection, legal move, capture, last move, check and focus without relying on color. Show check in text too.

| Input                       | Action                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arrows                      | Follow the visible orientation and scroll the destination into view. Announce the actual algebraic coordinate, piece, color, selection and check. |
| Home / End                  | First or last square of the visible row. Add Ctrl for the first or last square of the board.                                                      |
| Enter / Space, click or tap | Select a movable piece, then a legal destination. Dragging is optional. Observation and replay allow inspection only.                             |
| Escape / Tab                | Cancel selection / leave the board.                                                                                                               |

Use `snapshot.inCheck` for the accepted position. At an earlier replay ply, mark the side to move in check only if the canonical SAN for the move just played ends in `+` or `#`. Ply zero is never in check.

Activating the selected piece again deselects it. Choosing another movable piece switches selection. An illegal target keeps the selection and sends no command.

Use only [server-supplied legal moves](architecture/browser.md#uncertain-commands). A legal diagonal pawn move to the FEN en passant target is a [capture](design-system.md#board) even though the destination is empty.

For promotion, keep the accepted board position visible and name destination and color. Focus a keyboard-operable choice of queen, rook, bishop or knight. Give all four labeled, primary-size targets even with enlarged text on a phone. Require a choice. Cancel returns to the pending selection. Restore focus without scrolling.

While submitting a move, lock further submissions and keep the accepted board. Announce acceptance or safe rejection. Use a concise polite live region for accepted moves, turn changes, check and results. Preserve focus and omit streaming metrics. New moves interrupt motion. Commands never wait for animation.

### Replay

During live play, let readers inspect earlier SAN without moving the board or changing the current ply. Enable position navigation only in [post-game replay](product.md#post-game-experience). Open paused at the final ply. Preserve orientation through completion. On direct entry use the [board defaults](#board) for the viewer's role.

If the archive fails while access remains valid, keep the accepted final board, ply count, result and reason visible with **Retry**. Keep analysis of the accepted history and eligible rematch actions available. Until Retry succeeds, mark playback, position navigation and PGN export [unavailable](#control-behavior).

- **Previous move** and **Next move** step one ply. Previous move from ply one selects the initial position. Keep each action focusable but unavailable at its boundary, including both when there are no moves.
- Give the SAN list and the [evaluation alternative](#stockfish-analysis) one roving tab stop each. Include the initial position before the first SAN. Arrows move focus by one ply, Home and End focus the initial and final positions, and Enter or Space selects. Home and End replace separate First and Last buttons. Make every graph position reachable through the evaluation text or table.
- **Play** advances one ply every 1.5 seconds, independent of live pacing. At the end, Play starts from the initial position. With no moves keep it focusable but unavailable and explain why.
- Change Play to **Pause** during playback. Stop at the last ply, on manual navigation (including SAN or graph selection) or when hidden. Preserve the cursor. Only Play restarts it.
- Change the local cursor without gameplay commands. Synchronize board, last move, selected SAN, [commentary](#commentary), per-move measurements and evaluation. Keep selected SAN visible without page scrolling or focus changes. At ply zero scroll the list to the beginning. Keep result, reason and totals fixed.
- **Copy PGN** and **Download PGN** are secondary. Export only after [archive agreement](reference/frontend-integration.md#replay-history-and-analysis). Download canonical UTF-8 PGN as `neurochess-<uuid>.pgn` in all modes. Offer Retry and a selectable fallback for denied clipboard access.
- AI games offer primary **Set up a rematch** and secondary **Start with different settings**. Follow [draft rules](product.md#ai-rematch). Focus the setup heading, mark previous models pending discovery and explain required corrections.
- Offer **New private room** to eligible accounts and **Join another room** to guests.

### Focus during commands

Pause and Resume keep focus on the same control while pending and after acceptance. Responses never steal focus. When Start disappears, focus the current square only if the user has not moved focus. Page-load recovery never moves focus.

If a confirmed Stop or resignation removes the focused control and focus falls to the document body, reveal and focus the result heading. Preserve focus on passive completion. Invalidate destructive confirmations on game state changes regardless of focus.

## Game state and recovery

Keep [lifecycle](product.md#game-lifecycle) separate from activity and connection. Thinking, Retrying and Reconnecting describe current work. Apply [failure policy](product.md#failure-policy) and [retry rules](reference/frontend-integration.md#game-commands).

| Situation                  | Feedback and action                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup                      | Explain missing fields. Enable Start game when ready. Offer **Return to game** if the slot is occupied.                                                                                 |
| AI turn                    | Keep the board visible and show “Black is choosing a move…” for Black. Prevent duplicate requests.                                                                                      |
| Observed automatic retry   | Show “Invalid response. Retrying (1 of 2)…” or “(2 of 2)…”. Expose attempts in [Events](#statistics-and-events).                                                                        |
| Technical loss             | Name the losing color and explain three invalid outputs. Offer replay without Retry.                                                                                                    |
| Confirmed AI pause         | Follow the [pause reason and actions](#confirmed-ai-pauses).                                                                                                                            |
| Lost AI turn or Step reply | Preserve the board. Explain that the provider may have processed the request. Offer [**Synchronize and pause**](reference/frontend-integration.md#lost-ai-turn-response).               |
| Stale or duplicate command | Show brief synchronization feedback and refresh. Never append a speculative move.                                                                                                       |
| Completed or stopped       | Show result, winner if applicable, reason, relevant totals and [replay](#replay). Label aborts “Game stopped”. Distinguish draws, technical losses and stops. No continuation controls. |

While Pause or Stop is pending, show progress and follow the returned state. Never promise cancellation of a provider request or avoidance of charges.

Use three counts for a [logical turn](architecture/games.md#ai-failure-policy-and-invocation-records).

- **Attempt N** includes every recorded call with no fixed total.
- **Invalid outputs N of 3** includes only invalid model responses.
- **Automatic retry N of 2** appears only for observed retries within the current command. Use the turn's cumulative invalid count.

For example, an invalid output, a provider failure and another invalid output on manual continuation give three attempts and two invalid outputs. Attempt 4 is automatic retry 2 of 2.

### Confirmed AI pauses

Use the [pause reason for this revision](reference/http-api.md#pause-reason). Keep the paused board visible. **Resume** continues automatic play. **Next move** requests [one turn](product.md#game-lifecycle) only when the AI is to move. These are the user-directed retry controls. Do not add a separate Retry move button.

Apply [action permissions](architecture/browser.md#ai-game-session) and the restrictions below together. Keep confirmed **Stop** and eligible human resignation available independently of keys. Never continue automatically. Recovery can preserve the original cause. Do not repeat a completed recovery or discard a replacement key just because the cause persists.

**Pause reason pending or unavailable.** Until the [current report](reference/frontend-integration.md#enabling-game-actions) confirms the cause, keep the accepted board visible and mark **Resume** and **Next move** [unavailable](#control-behavior). Show that the reason is loading or could not be verified. After a failed or stale read, offer **Refresh** for the report once any cooldown ends. Keep confirmed **Stop** and eligible self-resignation available. A refresh never starts play.

| Pause reason            | Feedback                                                                                         | Available actions                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `manual`                | “Game paused”                                                                                    | Resume or Next move                                                                                                                           |
| `step`                  | The move completed and the game is paused.                                                       | Resume or Next move                                                                                                                           |
| `provider_error`        | Explain the safe cause of the provider interruption.                                             | Resume or Next move with a new command. Apply the exceptions below.                                                                           |
| `invalid_parameters`    | A saved value is outside the model’s current range or options and cannot be edited in this game. | Block Resume and Next move even if the API permits them. Offer confirmed Stop, then [rematch](product.md#ai-rematch) to correct the settings. |
| `controller_expired`    | “Game paused because control expired.”                                                           | Require [explicit recovery](reference/frontend-integration.md#game-commands) before Resume or Next move.                                      |
| `recovery`              | Recovery paused the game and released control.                                                   | Restore missing keys and acquire control on explicit Resume or Next move.                                                                     |
| `execution_interrupted` | The turn or retry was interrupted.                                                               | Resolve any [uncertainty](reference/frontend-integration.md#lost-ai-turn-response) and recover lost control before Resume or Next move.       |

- For `manual`, show “Game paused because this tab was in the background.” only when this visit [confirmed the automatic Pause](architecture/browser.md#ai-game-session) for the current game and revision. Otherwise use “Game paused”, including after reload.
- For `controller_expired`, attribute the pause to this tab only if this visit confirms it held control at expiry. The [lease](architecture/games.md#ai-controller-presence-and-recovery) may have expired in another tab or before anyone claimed it.
- For `provider_auth`, identify the affected seat with “This key is unavailable or was rejected”. Require a replacement source through [**Restore keys**](#credential-and-telemetry-rules) before continuation.
- For [`unsupported_model`](architecture/providers.md#ai-provider-boundary), explain that the selected model is unavailable for move generation. Keep the provider retry controls. Changing models requires confirmed Stop and a rematch. This failure alone does not call for a new key.
- On [`422 AI_PARAMETERS_INVALID`](reference/http-api.md#failure-handling), read the committed pause. Apply the same `invalid_parameters` rule after recovery even if the 422 was lost. Never stop automatically or ask for a replacement key for this alone.

### Private room interaction

Apply [room permissions](product.md#room-lifecycle-and-permissions) to the shared board, [replay](#replay) and confirmation controls. Keep turn and viewer color visible. Show connection and seated players’ presence only while the game is unfinished. Use the game snapshot to detect completion. Room admission can still say `waiting` or `joined` after play ends.

| Situation    | Feedback and actions                                                                                                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup        | Offer eligible accounts creation and a color choice. Explain that waiting occupies the unfinished slot. Guests can sign in or follow the invitation path.                                                                  |
| Invitation   | Follow [invitation entry](#invitation-entry). Warn about losing the code before leaving for authentication or onboarding.                                                                                                  |
| Waiting      | Show **Waiting for opponent** for the empty color. Owner actions are [**Invite opponent**](#invitation-sharing) and confirmed **Close room**.                                                                              |
| Joined       | Show each player's own identity, color and presence. White opens. Allow legal moves on turn and confirmed self-resignation. Only the owner sees **Close room**. Omit AI controls.                                          |
| Reconnecting | On local connection loss, show **Reconnecting** near the board. Keep the accepted board visible, mark opponent presence as unknown and block commands until synchronized. State a cause only when confirmed. No countdown. |
| Access lost  | Clear private views and end commands and subscriptions. Follow [room access recovery](reference/frontend-integration.md#recover-room-access). A new guest or old invitation cannot reclaim a seat.                         |
| Terminal     | Show the result and reason, including closure before Join. Clear connection and presence. Omit waiting and invitation controls. Use **Guest** and **Deleted player** from the safe participant data.                       |

Mark a seated player offline only when the synchronized connection's latest [presence frame](reference/http-api.md#private-room-websocket-protocol) says so. An offline opponent leaves local permissions intact. Offer **Retry** near the board only after the [automatic reconnect attempts](architecture/rooms.md#browser-room-reconnection) run out.

Confirm self-resignation and closure separately. State who wins on resignation and that closure stops play without a winner. On stale state synchronize before a new decision. Offer [identical move retry](reference/frontend-integration.md#game-commands) only when permitted. Announce waiting, join, connection and result changes without moving focus.

#### Invitation entry

[Open the link or paste the code](reference/browser.md#arena-entry-data). Resolve a valid link on entry. For manual input, resolve once the complete code passes [local validation](../packages/contracts/src/room.ts). Discard the previous result on edit. Ask for a corrected code without sending malformed input.

Before admission, disclose only whether the [invitation](product.md#invitations-and-entry) is **Joinable** or **Unavailable**. For fresh admission, enable **Join** only for a joinable invitation after the [identity and slot checks](architecture/browser.md#route-tree-and-reads). Wait for explicit Join before [guest bootstrap or admission](reference/frontend-integration.md#private-human-versus-human).

- If Join is unconfirmed, offer only an [explicit retry with the original inputs](reference/frontend-integration.md#game-commands), even if resolution now says unavailable. If the inputs are gone, check the unfinished slot and eligible history first. Never start a fresh admission automatically.
- On **Unavailable** during fresh entry or a confirmed `ROOM_UNAVAILABLE`, ask for a current invitation without guessing the cause or revealing private details. On `ROOM_SELF_JOIN`, explain that the owner cannot take both seats.
- For an occupied slot, including `GAME_CONFLICT` on fresh Create or Join, check `games.unfinished()` for the same identity. Offer **Return to game** only for the [authorized match](reference/http-api.md#shared-game-routes).
- If resolution fails, say that availability is unknown and offer to check again. On a rate limit, explain the [wait](reference/frontend-integration.md#deadlines-and-rate-limits) and preserve any pending command ID for explicit retry.

#### Invitation sharing

**Invite opponent** focuses and scrolls to a labeled sharing region without navigation or issuing a code. Group instructions, the selectable link and code, **Copy** with accessible feedback and fallback, **Replace** and **Revoke**. Remove the region on admission. Never recover invitations from storage or auth returns.

Show the link, code and Copy only for a [current local invitation](architecture/browser.md#private-rooms). Offer Replace if the code is lost, including after reload. After an unconfirmed change, [synchronize before retry](reference/frontend-integration.md#game-commands).

When a live invitation exists, confirm Replace and Revoke separately. Explain that the old invitation will stop working and the room will stay open. After revocation, show that no invitation is active and the slot remains occupied. Offer Replace to issue a new code and disable Revoke.

### Credential and telemetry rules

Use [Statistics and Events](#statistics-and-events) for measurements. Never expose credentials, raw provider payloads or server errors in the UI.

- Default to **Use for this tab**. Show **Cleared when you leave the game, refresh or close this tab.** Follow [seat key ownership](architecture/browser.md#private-data) and [key lifetimes](architecture/identity-and-credentials.md#session-only-credential). Never imply keys stay only on the device.
- In setup and **Restore keys**, filter saved choices to the seat's provider. Accounts may select a saved key or check **Save this key to my account**, enter a label and use a separate [**Save** action](#saved-keys). Never preselect a key or consent. Guests cannot save.
- Only Save submits the key for storage. Keep it separate from Load models, Start, Resume and Next move. In setup and Restore keys, a successful, failed or unconfirmed Save leaves the seat's source and masked tab key intact. Keep the loaded catalog, model and settings in setup.
- On confirmed success in setup or Restore keys, show and announce **Key saved**. Uncheck **Save this key to my account** and clear the label for that seat. Keep Save unavailable until the user opts in again and enters a valid label. For an unconfirmed save, follow [reconciliation and retry](reference/frontend-integration.md#saved-credentials).
- [Refresh metadata](architecture/browser.md#ai-game-session) after saving. The saved key appears in the list and requires explicit selection to replace the tab key. Switching sources in [setup](#ai-setup) requires **Load models** again. Recovery keeps the game's fixed configuration and waits for explicit continuation.
- On [game re-entry](product.md#recovery-by-mode), show the seats and providers needing keys. Require explicit sources for each AI seat. Ordinary Pause keeps available keys and details without opening a key editor. For missing, unavailable or rejected keys, expose **Restore keys** near the paused board. If a [saved key changes during active play](architecture/browser.md#ai-game-session), wait for a confirmed pause before opening the dialog.
- **Restore keys** opens a dialog only on request. Include affected seats, source selection, reveal, persistence guidance and gated Resume. Keep fields mounted for the paused revision even when ready. Preserve board and details behind the dialog.
- **Keep paused**, close and Escape dismiss without a command. Mask fields, restore focus to Restore keys and keep the banner. The closed dialog is inert and absent from the accessibility tree. Reopening preserves values and choices in page memory and the form until the credential, revision or visit lifetime ends.
- Typing and selection never resume or step. Require explicit Resume or eligible Next move. Keep provider and command recovery near the board, separate from Stockfish Retry.
- Preserve masked metadata during checks. Show changes, failures and lost access. Follow [revocation policy](product.md#saved-credential-use-and-revocation) in setup, recovery and Events. A `provider_auth` record alone cannot establish provider dispatch.

## Account and history

### Authentication and profile

Use shared controls for email, Google, GitHub, verification and password reset. Allow paste and password managers. Explain [guest separation](product.md#identity-changes-and-account-linking) before sign-in. Give actionable feedback and follow the [destinations and return rules](reference/browser.md#account-ui).

Keep these [public forms](architecture/browser.md#route-tree-and-reads) available with an existing session. Show the signed-in account and an **Account** link. Opening a form never signs anyone out, switches accounts or submits the form. Validate [password length in code points](product.md#emailpassword-lifecycle) with the shared request schema on submission and [clear passwords immediately](architecture/browser.md#private-data). Avoid HTML `maxlength` and `minlength` constraints that count UTF-16 units.

| Route                   | Interaction                                                                                                                                                                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/auth/sign-up`         | Offer registration with email and a new password, or sign-in with Google or GitHub. On registration acknowledgement, open **Verify email**. Explain that the account may already exist if no mail arrives.                                                                                           |
| `/auth/sign-in`         | Accept email and an existing password, Google or GitHub. On `AUTH_EMAIL_NOT_VERIFIED`, link to **Verify email** without sending mail. Offer password recovery. [Check the session](reference/frontend-integration.md#account-and-guest-entry) after sign-in.                                         |
| `/auth/verify`          | Explain how to follow the emailed link. If no mail arrives after one minute, offer **Resend verification link** with an email field. Include a **Sign in** link. Verification never signs the user in.                                                                                               |
| `/auth/forgot-password` | Request a reset link by email. Explain how to follow the link and offer **Sign in**.                                                                                                                                                                                                                 |
| `/auth/reset-password`  | Accept a new password only with a [reset token](reference/browser.md#incoming-url-fields). For a missing, malformed, expired or rejected token, offer **Request a new reset link** at `/auth/forgot-password`. After success, require explicit sign-in. Unverified accounts still need verification. |

For registration, resend and reset initiation, acknowledge receipt without revealing eligibility or promising delivery. On a rejected verification link, offer **Verify email** to request another. If an email or OAuth method is unavailable (`404 AUTH_NOT_FOUND`), explain this and offer another available method. Follow [auth recovery](reference/frontend-integration.md#other-operations) for lost replies.

On `AUTH_REAUTH_REQUIRED`, discard the deletion confirmation and explain the [five-minute sign-in requirement](product.md#private-history-and-deletion). Offer **Sign in** again. After email or OAuth sign-in, provide an explicit **Account** link at the normal destination. Require fresh confirmation for the displayed account.

Use the same username onboarding for every method. Show initials for a missing or failed avatar and allow [provider avatar removal](product.md#usernames-and-avatars). Keep account deletion separate from username and avatar editing.

### Saved keys

On [Provider keys](reference/browser.md#credential-ui), list provider, user label, masked metadata and Revoke before the add form in reading and keyboard order. Keep one mounted form, entered key and explicit consent through reflow and metadata refresh. Follow [standalone field ownership](architecture/browser.md#private-data) and clear the key on submission, including when the outcome is uncertain. Keep the persistence explanation beside Save. Confirm revoke and clear separately and explain effects on selected keys.

- Start **Save this key to my account** unchecked. Explain persistence before submission. Enable **Save** only with consent, a provider, a key and a [valid label](../packages/contracts/src/credential.ts). Keep the key out of the label.
- Show the masked suffix only when supplied. To distinguish identical labels with matching or missing suffixes, include the creation time and credential ID in the visible and accessible choices. If the [record generation](reference/http-api.md#saved-credential-api) changes under an ID, discard the old selection or confirmation and require a fresh choice.
- On `CREDENTIAL_LIMIT_REACHED`, explain the [account limit](reference/http-api.md#saved-credential-api) and offer revocation before another save. If encryption is unavailable, users can still list, revoke and clear keys or use a tab key.
- A `CREDENTIAL_UNAVAILABLE` error alone cannot identify the cause. For an unconfirmed save or `CREDENTIAL_CONFLICT`, show the [reconciliation outcome](reference/frontend-integration.md#saved-credentials) before offering a retry. Never imply that matching metadata proves the key text.

### History and deletion

Follow [history scope and sign-in requirements](product.md#private-history-and-deletion) and the [browser flow](reference/browser.md#private-history). Show mode, the localized date from `finishedAt`, distinct state and result, and a native **Open replay** link. Provide empty and load-error states. Explain sign-in and the absence of guest history.

Label White and Black from the [history entry](../packages/contracts/src/history.ts). Show the current username, **Guest** or **Deleted player** for each human participant. Use **Unassigned** for the empty seat in a room closed before Join. For an AI seat show the provider and full model ID. On narrow screens stack the fields and let names, model IDs and the full game UUID wrap without truncation.

Expose the complete game ID in each row and include it in the deletion control's accessible name and confirmation. Restore focus after deletion. Confirm each destructive action separately with Cancel focused first. Prevent duplicate submission and distinguish confirmed from uncertain outcomes.

| Confirmation   | Explain                                                                                                                                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delete game    | Solo removal is permanent. For a shared game the requester loses history, replay and PGN. An entitled opponent can keep the game and see the current username.                                                                                            |
| Clear history  | Apply those effects across all pages of terminal games.                                                                                                                                                                                                   |
| Delete account | Keep available before onboarding. Require [recent sign-in](product.md#private-history-and-deletion). Explain that unfinished shared games stop and [anonymized records](product.md#shared-room-retention) may remain for the opponent, including a guest. |

Never promise removal of another participant's record or downloaded PGN.

## Localization and copy

Route all copy through [feature catalogs](architecture/browser.md#localization-and-tests). Translate complete messages with named placeholders. Format dates, numbers and currency by locale. Preserve chess and provider identifiers. The [API catalog](../apps/api/src/locales/en.ts) owns server messages.

Describe the condition and the next useful action. During discovery distinguish an empty catalog, no search matches, an unsupported model and a failed request. Avoid technical dumps, claims of model understanding or promises about latency. Treat names, avatars, commentary and error details as untrusted. Keep protected data out of diagnostics.

## Accessibility and acceptance

Target WCAG 2.2 AA. Normal text requires at least [4.5:1 contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html). Essential graphical/control indicators require [3:1 against adjacent colors](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Primary controls are at least 44px high. The standard's [minimum target-size guidance](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) also governs dense board/table interactions.

Never clip or cover focus. On board squares, focus stays distinguishable from selection on both square colors. Provide semantic landmarks and headings, labeled fields, accessible error associations, chart alternatives, and polite state announcements. No essential information depends solely on color, animation, dragging, hovering, or icons. `prefers-reduced-motion: reduce` removes movement and pulsing while a static activity label remains, including when the preference changes during a transition.

Check each screen before accepting it. Follow [Phase 6 acceptance](roadmap.md#phase-6-acceptance) for checks that depend on later screens.

1. Check both themes at 320, 390, 768, 1024 and 1440px. Keep the board and primary actions reachable without horizontal page scrolling. Check 200% text, mobile keyboards, long identifiers and 50% text expansion.
2. Use the keyboard for navigation, theme and full screen, setup, tabs, dialogs, board selection, castling, en passant, promotion and underpromotion, replay and export. Check visible focus, focus return and reduced motion. Verify native exit and the unsupported full-screen case.
3. Check the [mode matrix](#game-screens) in play and replay, including Events access, equal seats for identical models and delay reset on reload. Test missing commentary, the [replay example](#commentary) and an open full-text dialog across moves.
4. Check [recovery](#game-state-and-recovery) across retries, provider pauses, lost replies, refresh key loss, missing metrics, stale commands, disconnects, checkmate, draws, technical loss and aborts. Verify guest restrictions on saved keys and room creation.
5. Check each screen against [Quiet](design-system.md). Verify board positions independently. Run the [baseline](development.md#verification) and update tests for behavior changes.

Keep revision, environment, commands, results and safe evidence with the change or CI. Track milestone completion in the [roadmap](roadmap.md).

### Validation limits

- The redesigned interface has no automated end-to-end or browser performance coverage yet. Server and headless client tests cannot establish browser behavior.
- DOM semantics, focus tests and automated accessibility checks do not establish actual screen-reader speech or full accessibility conformance. Use the [physical browser release matrix](reference/testing.md#physical-browser-release-matrix) for reader checks through authentication, setup/recovery, board/promotion, rooms, dialogs, graph/table selection, history and export.
- Bundled engines, touch emulation, keyboard scrolling and root-text enlargement do not establish branded-browser or physical Safari/iOS/Android behavior, browser/OS zoom, on-screen keyboards or native swipe/scroll chaining. These require the physical release matrix for the candidate being accepted.
- Automated keyboard acceptance uses the Ubuntu 24.04 browser baseline. The pinned Windows WebKit port skips links during native Tab traversal, so Windows runs use the [matching Linux browser server](reference/testing.md#windows-browser-server). Real Safari keyboard preferences and platform behavior require physical checks.
- The [production lab budgets](reference/browser.md#responsive-layouts-and-performance-budgets) target Chromium desktop/touch emulation, initial bundle measurements, engine loading, sampled worker resources, 200-ply replay and injected lifecycle events. They do not establish device-wide memory use, low-memory phone behavior, OS background throttling, safe-area hardware or field-performance baselines.
- Token contrast alone does not establish rendered contrast. Check actual piece/square colors, board state and focus keylines, graph marks/text, control focus and disabled labels alongside axe and visual inspection. System color overrides and assistive display settings remain outside this coverage.

Update this section only when a coverage gap or verification boundary changes; do not append run logs.
