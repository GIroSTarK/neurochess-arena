# Interaction contract

**Scope:** How the interface behaves in any visual design

## Purpose and authority

This contract owns controls, feedback, recovery, keyboard play, copy and accessibility. It leaves color, typography, sizes and placement to the [design system](design-system.md), which can change without changing these rules.

[Product behavior](product.md), [architecture](architecture.md) and the [accepted ADRs](decisions/README.md) remain authoritative for domain rules, permissions and data flow.

Labels given here are part of the contract. Browser tests find controls by role and accessible name, so changing a label means updating the localization catalog and the affected tests in the same change.

## Navigation and layout changes

Navigation offers Arena, Private rooms, History and account access on every screen size and marks the current page with `aria-current`. Guests see “Guest session” and “Sign in”. A private game marks Arena for AI play and Private rooms for human play. The development Sandbox has its own item, separate from Arena, only when it is enabled.

Never hide an essential action to fit a screen into one viewport. Normal vertical scrolling is fine.

Resizing, rotation and text enlargement keep the board, its keyboard position, orientation and pending promotion. They also keep open details, dialogs and entered values. A layout change never focuses a hidden control or starts new data work.

## Game screens

In AI games, Pause/Resume, Next move, own-color resignation when applicable and confirmed Stop are the primary actions. Keep them near the board and reachable before secondary tools at every text size. Next move is enabled only for an eligible paused AI turn. AI observation never offers resignation. **Delay between moves** offers 0.5, 1.5 and 5 seconds, and terminal replay omits it. Pacing, board flip and keyboard help never resume paused play.

Give both models' latest commentary equal prominence. Use the latest ply during play and the selected ply during replay, including its own pending, missing, human-move or initial-position message. A full-text view belongs to the move it was opened for. Continued play and resizing keep that view and its text.

A new or newly opened game starts with its moves selected. Completion, data refresh and replay navigation keep the detail view the viewer chose. Human rooms offer Moves and Analysis only, without commentary, telemetry or cost.

New commentary, pending measurements and routine guidance must not move the controls or the move list. Reserve their space before the first move and while details load.

Background checks of saved keys and game telemetry keep the current text, data, and controls in place while the request is pending. Apply changed results when they arrive and show failures or loss of access. New-move details stay pending until records for that move arrive, without borrowing the preceding move's explanation or usage. Analysis totals retain the history boundary of their last successful read. Analysis and Events label stale records and explicit refreshes. Leaving a game or losing access clears retained private data.

Follow the [telemetry accounting contract](architecture/providers.md#telemetry-and-cost): label costs as USD estimates and identify all-attempt totals separately from accepted-call measurements. Show concise unavailable reasons, partial coverage and a clearly labeled known estimate subtotal when available. Complete-game and seat totals remain independent of replay selection; per-move details follow the selected ply. Events keep known failed/discarded calls and turns without an accepted move inspectable.

### AI setup

Treat both seats equally and put White before Black in reading order. Keep the provider, credential, discovery and model fields of a seat together. Advanced parameters are optional and start collapsed. Show guest saving guidance once, while every session-key field keeps its lifetime explanation.

Keep both seat forms mounted. Layout changes preserve all entries. When a mode or color change [turns an AI seat into a human seat](architecture/games.md#human-turns), clear only that seat's AI settings, tab key or saved-key selection and model list. Switching it back to AI requires choosing a source and loading models again. Preserve the other AI seat's entries.

If the design collapses a finished seat, mask its key, show its color and model, and offer a way to reopen it. When validation blocks Start for a collapsed seat, open that seat automatically.

### Development Sandbox

Show both participants, turn, lifecycle and service readiness. Keep the keyboard order consistent, with orientation and inspection before the final abort action.

## Control behavior

Apply this shared state contract to each control family where relevant:

| State           | Behavior                                                                                                                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default         | Persistent label and a clear enabled action. A placeholder is supplemental.                                                                                                                                                                                     |
| Hover / pressed | Never changes the layout. Touch users retain the same actions.                                                                                                                                                                                                  |
| Focus           | Always visible around the full target. Selection, focus and validation are separate cues.                                                                                                                                                                       |
| Disabled        | Keep text readable and explain the unmet prerequisite nearby. Do not make a disabled action the only path to its explanation. Mark an unavailable action with `aria-disabled` so it stays focusable and rejects activation instead of blurring a keyboard user. |
| Loading         | Keep the label and reserved space, add a short activity message and prevent duplicate submissions. Announce completion once. Do not fabricate progress percentages or countdowns for provider requests.                                                         |
| Empty           | State what is absent and give a useful next action. Empty discovery, empty history, and missing commentary use different copy.                                                                                                                                  |
| Error           | Pair a safe cause with recovery, retain non-secret entered values, and associate field errors with the affected control.                                                                                                                                        |

On narrow screens and with enlarged text, long labels, names and model identifiers wrap instead of being cut off, and controls grow with them. Tables retain headers, using a labeled local scroll area only when the content cannot reflow. Dialog actions stay reachable above the mobile keyboard, as do the focused field and the recovery action.

| Component          | State and interaction requirements                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button             | One primary action per task region. Pending keeps width and label context; prevent duplicate submission. An icon-only button has an accessible name and a tooltip that also opens on focus. The conventional dialog close icon needs only the accessible name.                                                                                                                         |
| Field              | Connect hint/error through accessible descriptions. Validate on submit or completed interaction, not each initial keystroke. Never rely on placeholder text as the label.                                                                                                                                                                                                              |
| Secret field       | Mask by default and after clearing the field. Offer an explicit show/hide control and disable it while the field is empty. Explain persistence. Reveal only the value currently entered in memory. Saved credentials display masked metadata and never reveal stored plaintext. No real keys in examples.                                                                              |
| Model combobox     | Search within the selected provider. Results overlay the form without moving neighboring fields and fit the available viewport. Arrow keys scroll within the list; Enter selects; Escape closes. Label loading, empty results, discovery failure, and unsupported capability distinctly. Provider/model options come from the backend. Keep the selected identifier available in full. |
| Parameter controls | Render only supported fields with server-provided bounds/options. Reconcile dependent fields when the model changes. Never invent a universal temperature/reasoning matrix.                                                                                                                                                                                                            |
| Checkbox / radio   | Space changes checkbox; radio group uses arrows. Saved-key opt-in starts unchecked and appears only for authenticated users.                                                                                                                                                                                                                                                           |
| Tabs               | Roving tab stop, arrows move focus, Enter/Space activates. Preserve local panel state. Avoid automatic activation when loading would be expensive.                                                                                                                                                                                                                                     |
| Status indicator   | Combine a label with an icon or shape. Separate identity, activity, lifecycle, and connection roles. Do not use color alone or a spinner without explanation.                                                                                                                                                                                                                          |
| Banner             | Give a short cause, the consequence and a recovery action. Persistent when action is needed. Provider errors belong beside game controls; field errors stay beside fields. Announce changes once.                                                                                                                                                                                      |
| Dialog / sheet     | Move focus inside, contain it, allow Escape, and restore focus to the trigger. If the trigger is no longer visible, focus the control that replaced it. Destructive confirmation initially focuses the safe action. Dismissing key recovery leaves the game paused.                                                                                                                    |
| Tooltip            | Available on hover and keyboard focus. Essential instructions and unavailable-state explanations must also work on touch.                                                                                                                                                                                                                                                              |
| Table / list       | Use actual table semantics for tabular data. Keep unavailable distinct from zero, and skeletons distinct from empty results.                                                                                                                                                                                                                                                           |

## Arena components

| Component            | Required behavior                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Player summary       | Explicit White/Black label, human name or provider and model, optional avatar, activity. Equal prominence for both seats, including identical-model matches. Provider branding never replaces the seat label. Human seats omit AI-only fields. If a compact name is shortened, pointer, touch and keyboard users can open the complete identity as text from a control named with the seat. |
| Chessboard           | Exactly 8×8 with 64 usable squares; White at bottom by default for AI observation, the human's color at bottom for play. Coordinates remain correct after a flip. Server-accepted state is authoritative.                                                                                                                                                                                   |
| Board overlays       | Selection, legal target, capture, last move, check and keyboard focus each have a distinct cue that works without color and on both square colors. Check also appears as text.                                                                                                                                                                                                              |
| Evaluation indicator | Label “Stockfish evaluation”; positive numeric scores favor White, negative favor Black. Mate values name the benefiting color. Pending/unavailable remains explicit; never imply an evaluation is a win probability.                                                                                                                                                                       |
| Playback controls    | Pause, Resume, Next move, selected speed, Stop where the mode permits. Next move is available while paused with required credentials ready. Explain speed as presentation pacing; it is not a chess clock or a guarantee of provider latency.                                                                                                                                               |
| Move list            | Move number, White SAN, Black SAN, current/selected move. UCI remains the machine format. A long list scrolls within its own area so later actions stay reachable. Preserve reader scroll when they inspect earlier rows. Replay selection synchronizes the displayed position, commentary, evaluation, and per-move metrics.                                                               |
| Commentary entry     | Color, model, associated move, concise text, optional measurements.                                                                                                                                                                                                                                                                                                                         |
| Telemetry row        | Accepted-call latency/input/output tokens and all-attempt move estimate. Events expose individual calls; Analysis compares game and seat totals with incomplete coverage explicit. Use consistent units.                                                                                                                                                                                    |
| Evaluation graph     | Move/ply axis, neutral baseline, selected-move marker, labeled score or mate. Keep unknown samples as gaps. Provide selected values and an accessible tabular/text equivalent. Do not draw mate as an invented numeric centipawn score.                                                                                                                                                     |
| Event history        | Group ordered AI attempts by logical turn. Show each attempt number, outcome and safe failure reason, explain retries and show the game's terminal reason. Keep invalid-output counts separate from attempt numbers. Never include raw provider payloads or credentials.                                                                                                                    |
| Result summary       | Result, winner where applicable, termination reason, totals, replay actions, PGN copy/download. Draw, technical loss, and stopped game receive their own wording. A generic “Error” cannot replace the result.                                                                                                                                                                              |

**Events** uses [private invocation records](architecture/games.md#ai-failure-policy-and-invocation-records) and the terminal reason from the game snapshot. Show Pause, Resume and controller recovery as live match feedback. Events has no persistent timeline of those actions.

Commentary is viewer-facing explanation, never a transcript of hidden reasoning. Render it as untrusted text; the empty state is exactly **No commentary provided**. Keep it visually separate from Stockfish analysis. Neither commentary nor analysis changes legal move authority or enters the opponent's model prompt.

## Stockfish analysis

Apply the [product analysis policy](product.md#stockfish-analysis) to AI observation, either human color against AI, human rooms, and private replay. Label scores as client-computed Stockfish evaluation, expose engine/profile and achieved depth, and distinguish incomplete backfill and unsaved local results. When several [profiles are registered](architecture/analysis.md#engine-and-analysis-profile), label scores from earlier profiles. Keep the current position's pending/computing state explicit; never borrow a previous ply's score while waiting.

Show positive/negative centipawns in pawn units with White/Black meaning independent of board orientation. Mate labels name the benefiting color and moves to mate; verified distance zero reads as checkmate. The game result remains a separate label. Gaps, mate markers, and mixed-profile markers need a textual equivalent; do not join unknown samples or map mate to invented centipawns. Graph/replay selection and the accessible text/table view refer to the same ply and preserve keyboard focus.

Suspension explains that analysis resumes when the page is visible. Unavailable copy gives a concise reason and a distinct analysis Retry action when applicable, without replacing gameplay/provider recovery controls. Do not announce every streamed engine update, steal focus, display principal variations/best moves, or add move-suggestion interactions. Link engine attribution to the distributed license and corresponding source.

Wherever a game screen summarizes the evaluation, keep the selected score, persistence state, pending/unavailable/suspended copy, any warnings about the analysis profile and applicable Retry visible. The sample's profile and achieved depth may sit behind a disclosure. Closing it never hides Not saved or recovery actions. Retry analysis remains independent of Resume and AI turns.

## Keyboard and chess interaction

### Replay

Replay opens at the final ply. Board position, last-move markers, selected SAN, commentary and current evaluation follow the same cursor; the initial position has no previous-move commentary. Terminal reason/result and whole-game totals stay unchanged. If replay loading fails, retain the accepted final board and matching ply count with explicit Retry. Replay never requires provider credentials.

Replay navigation keeps the selected SAN visible in the move list without moving page scroll or keyboard focus. Returning to the initial position scrolls the list to the beginning.

Copy PGN and Download PGN are secondary actions. Export failure remains retryable, and denied clipboard access exposes selectable canonical PGN text. Sandbox offers New game. Rooms offer New private room to an eligible account or Join another room to a guest.

In private AI replay, offer the primary **Set up a rematch** and secondary **Start with different settings** with the result. After a confirmed Stop or resignation removes the focused control, reveal and focus the result heading if focus fell to the document body. Passive completion preserves the viewer’s focus.

Follow the [AI rematch contract](product.md#ai-rematch). Focus the setup heading, show the previous model pending fresh discovery, and explain any required model or setting correction before Start.

### Board

Use an accessible [grid interaction pattern](https://www.w3.org/WAI/ARIA/apg/patterns/grid/) with one square in the page tab order. Arrows move by the board's visible orientation; square labels always announce the actual algebraic coordinate, piece/color, and applicable selection/check state. Enter or Space selects a movable piece and confirms a legal destination; Escape cancels the selection. Home/End move within a row; Ctrl+Home/End move to the first/last visual square. Keyboard navigation scrolls its destination into view; restoring focus after the promotion dialog closes preserves the scroll position. Tab leaves the board.

Support click/tap source then destination as well as optional dragging. A promotion opens a keyboard-operable choice of queen, rook, bishop, or knight; never silently force a queen. Label all four choices and give each a primary-size target, including on narrow screens and with enlarged text. Name the destination and color, move focus into the choice, and keep the accepted board position visible. Cancel returns to the pending selection. Pending human submissions lock further move submission, preserve the accepted position, and announce confirmation or a safe rejection. In AI observation and replay, allow inspection without enabling human moves.

Announce accepted moves, turn changes, check, and results through a concise polite live region. Do not steal focus on a move or announce every changing metric. A reconnect must restore an authorized snapshot before interaction resumes.

Stepping quickly through moves interrupts the previous piece movement. No network command waits for an animation to finish, and a telemetry update never replays a move.

### Focus during commands

Routine move/lifecycle feedback preserves the positions of the status summary, controls and move history. Reserve room for localized variants without duplicating interactive controls. Error details may expand for readability; the terminal result/replay view is a separate layout transition.

Pause and Resume preserve focus on the same control during pending and accepted commands. Unavailable actions, including lifecycle, replay navigation, PGN export, Start, and New game, remain focusable and visibly disabled through `aria-disabled`, but reject activation and a held activation key. Returning responses must not steal focus if the user has moved elsewhere. When an accepted Start or Sandbox New game removes the activated control, focus lands on the board's current square; recovery on page load never moves focus. Updated game state invalidates destructive confirmations independently of control focus.

## Game state and recovery

Keep **game lifecycle**, **turn activity**, and **connection status** separate. “Thinking”, “Retrying”, and “Reconnecting” are presentation/activity descriptions, not additional canonical game states.

Use three distinct counts from the [logical turn](architecture/games.md#ai-failure-policy-and-invocation-records). **Attempt N** numbers every recorded attempt without a fixed total. **Invalid outputs N of 3** counts only invalid model responses. Show **Automatic retry N of 2** only when a retry is observed in the current command, using the turn's cumulative invalid count. After an invalid output, a provider failure and another invalid output on manual continuation, Events shows three attempts and two invalid outputs. Attempt 4 is automatic retry 2 of 2.

| Situation                                                 | Treatment                                                                       | Action / outcome                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Configuring                                               | Clear missing-field guidance                                                    | Start game only when configuration is ready. Existing active/paused game shows Return to game.        |
| Active AI turn                                            | Activity indicator and “Black is choosing a move…”                              | Prevent duplicate turn requests; keep the last accepted position visible.                             |
| Automatic retry after invalid model output                | Warning “Invalid response. Retrying (1 of 2)…” or “(2 of 2)…”                   | Show only an observed retry. Keep attempt details in Events.                                          |
| Third invalid model response                              | Completed result with “Technical loss” and the losing color                     | Offer replay without a retry action.                                                                  |
| User-paused AI game                                       | “Game paused”                                                                   | Resume; Next move when ready; Stop.                                                                   |
| Provider auth failure                                     | Paused with “This key is unavailable or was rejected” for the affected seat     | Update key, then user-directed retry.                                                                 |
| Provider quota, timeout, network, or availability failure | Paused; a specific safe cause and preserved board                               | Retry move when the user chooses. These failures never count as a technical loss.                     |
| AI refresh recovery                                       | Paused; session-key re-entry or explicit account saved-key selection            | Supply a credential for each configured AI seat, then Resume or Next move.                            |
| Human-room disconnect                                     | Connection warning; preserve position and identify the disconnected participant | Reconnect without countdown or forfeiture. Follow the server lifecycle; do not invent a timeout loss. |
| Stale/duplicate command                                   | Brief synchronization feedback                                                  | Refresh current state; never append a speculative move.                                               |
| Normal completion                                         | Neutral result with explicit reason                                             | Replay and PGN export; no continuation controls.                                                      |
| Stopped/owner-aborted game                                | Neutral “Game stopped”, state `aborted`                                         | Retain history for registered participants; no misleading completed/chess-loss label.                 |

While a pause/stop request is pending, show that the command is being applied and follow the returned server state. Do not promise that a provider request already in flight was canceled or that its cost was avoided.

### Private room interaction

Follow the [room state and permission matrices](product.md#room-lifecycle-and-permissions) and [shared retention policy](product.md#shared-room-retention). Reuse the board, promotion, player summaries, replay, localization, and confirmation primitives. Keep the board oriented to the viewer's assigned color, including a Black owner.

| Situation                         | Presentation and permitted actions                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup at `/rooms`                 | Account/profile-gated creation, explicit color choice, and an explanation that waiting occupies the unfinished-game slot. Guests can follow a separate invitation-join path.                                                                                                                                                                                                                 |
| Invitation entry at `/rooms/join` | Link/code input, bounded joinable/unavailable feedback, and explicit Join. Show no opponent identity, color, board, moves, or private game link before admission. Sign-in guidance explains that leaving for authentication/onboarding requires reopening or pasting the invitation.                                                                                                         |
| Waiting at `/games/:gameId`       | **Waiting for opponent** identifies the unfilled seat, rather than Offline. Show the waiting color and room connection with the board. No legal moves or resignation. Owner can focus the sharing region with **Invite opponent**, or confirm Close room. Revocation keeps the waiting room and slot. After reload, offer replacement rather than imply the raw invitation can be recovered. |
| Joined and synchronized           | Show each player's own label, color, and presence; White moves first regardless of ownership. Turn and room connection stay visible with the board. Enable only the viewer's legal turn and confirmed self-resignation. Owner alone also sees Close room. No Pause/Resume, provider inputs, or AI activity controls.                                                                         |
| Disconnect, return, or restart    | Keep connection/presence separate from game state. Preserve the last accepted board while reconnecting and block new commands until synchronization. Put the cause and explicit connection retry or identical pending-move retry near the board. An offline opponent does not disable an otherwise authorized local move or owner closure. No countdown, forfeiture, or recovery Pause.      |
| Access or identity lost           | Clear private views and stop commands/subscriptions. Explain session/sign-in recovery without suggesting a new guest or old invitation can reclaim the seat. Guest expiry does not end the opponent's game.                                                                                                                                                                                  |
| Terminal room                     | Read-only result/reason, replay, and PGN while entitled. Aborted waiting games remain distinguishable from chess losses. Use **Guest** or **Deleted player** labels as supplied by safe participant projections; never label both human seats with the viewing account's name.                                                                                                               |

Group invitation explanation, selectable link/code, Copy feedback and fallback, Replace, and Revoke in one labeled sharing region. **Invite opponent** moves focus and scrolls to that region without navigation, a new invitation, or a gameplay command. The region has a visible keyboard focus indicator. Joining removes it; invitation ownership and page-memory lifetime remain unchanged.

Self-resignation and owner closure have separate Cancel-first confirmations. Resignation awards the opponent a win; **Close room** stops the game as aborted, preserves eligible history, and frees both slots (only the creator's while waiting). Stale destructive commands require synchronization and a fresh decision. Do not automatically repeat them after reconnect.

For shared terminal games, deletion copy must explain that the requester loses history, replay and PGN access, the opponent can retain access, and the living account's username remains visible to them. Clear-history explains the same per-participant effect for shared games and the existing permanent removal of solo games. Account deletion must explain that unfinished shared games stop and anonymized shared records may remain for the opponent, including temporary guest access. Do not promise to erase another participant's record or downloaded PGN. Keep Cancel initially focused, prevent duplicate submissions, and distinguish confirmed from uncertain outcomes.

Invitation secrets remain only in the active entry/issuance lifetime described by the [product invitation policy](product.md#invitations-and-entry); never recover them from browser storage or auth return URLs. Copy success and failure have accessible feedback and a selectable fallback. On desktop/mobile, preserve keyboard/touch moves and promotion, visible focus, reduced motion, and longer text. Announce waiting, join, connection, and result changes without moving focus on ordinary updates or revalidation.

### Credential and telemetry rules

- Session-only is the default. Label it **Use for this tab** with **Cleared when you refresh or close this tab.** Keep raw values only in page memory and the minimum backend request scope described in [ADR-0004](decisions/0004-bring-your-own-key-security.md).
- Authenticated users may explicitly select an existing saved credential or check **Save this key to my account**. Explain persistence before submission. Never preselect the save checkbox, imply guests can save, or claim a key stays only on the user's device.
- On refresh, show which seats/providers need keys. Accounts may choose a saved key explicitly for each seat; never preselect one or restore its previous selection. Dismissing recovery leaves a persistent banner. Preserve configuration and accepted position, but never restore raw keys from browser storage.
- Ordinary Pause keeps the available keys and the commentary and details, without a key-editing action. Missing, unavailable or rejected credentials show **Restore keys** near the board. Follow the [credential policy](product.md#saved-credential-use-and-revocation) in setup, recovery and Events. A `provider_auth` failure alone does not establish that the provider received a request.
- Recovery never opens automatically or replaces the game details. Restore keys opens a dialog with only the affected AI-seat fields, reveal controls, explicit session/saved source selection where available, the persistence explanation, and gated Resume. Keep fields mounted for that paused revision even when typing makes them ready.
- **Keep paused**, the dialog close control, and Escape close recovery without a lifecycle request. Retain entered values in the existing page-memory owner and form DOM, mask them on dismissal, and restore focus to Restore keys. Closed dialog content is inert and absent from the accessibility tree. Reopening retains those same fields and source choices; refresh, route departure, identity loss, and existing credential/revision boundaries still clear them. Typing and source changes never resume or step; Resume or an eligible Next move remains explicit. The board and open details keep their state behind the dialog across resizing. Both continuation and dismissal remain reachable on narrow or enlarged layouts.
- Provider quota, timeout, network, and availability failures retain a safe cause and explicit provider continuation near the board, separate from credential replacement. Uncertain commands retain **Synchronize and pause** and the applicable identical-command retry in that same area. Analysis Retry stays independent of both.
- Use **Estimated cost** or **Est. cost** where space is limited. Unknown usage or pricing displays **Unavailable**, with a concise reason where available. Do not substitute zero or sum incomplete data as a complete total. Keep per-move details available even when an aggregate is unavailable.
- “Latency” is measured response duration; it is not a countdown. All provider names, model names, usernames, avatars, commentary, and error details are untrusted rendering inputs.

## Page flows

History rows show the participants, result and the native Open replay link, with mode and date as supporting details. Each row can expose its complete game identifier. A deletion control's accessible name and confirmation always contain the full reference so identical games remain distinguishable. Retain focus recovery after deletion.

Saved-key management presents the existing keys before the add-key form in reading and keyboard order. Reflow and metadata refresh preserve the single mounted form, entered key, and explicit consent. Keep the persistence explanation with Save, show masked metadata only, and require confirmation for revoke/clear. Profile keeps account deletion apart from avatar and username editing.

| Flow            | Requirements                                                                                                                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI versus human | Reuse one AI configuration section plus the human color choice. Permit moves only on the authorized human turn. Human resignation uses explicit confirmation; no AI-resign control.                                                                                                                                                                |
| Authentication  | Email/password, Google, GitHub, verification, and password-reset forms use the same controls. Allow paste and password managers. Explain guest-game separation before sign-in and follow the [identity-transition and linking policy](product.md#identity-changes-and-account-linking). Give actionable feedback and preserve a clear return path. |
| Private rooms   | Authenticated owner creates and chooses color. Invitation link/code admits a participant, with no spectator access. Guests may join; creation requires sign-in. Follow the [room interaction contract](#private-room-interaction).                                                                                                                 |
| History         | Private rows show players, mode, date, result/state, and replay access. List completed and aborted games together, newest first, with distinct state labels; keep unfinished recovery separate. Include empty/load-error states and explain how to sign in and guests' lack of durable account history.                                            |
| Credentials     | Provider, user label, masked metadata, and revoke action. No plaintext readback. Explain effects when a selected credential is revoked.                                                                                                                                                                                                            |
| Deletion        | Separate terminal game deletion, terminal history clearing, credential revocation, and account deletion confirmations. Follow the [deletion scope](product.md#private-history-and-deletion), focus Cancel initially, and prevent duplicate submission.                                                                                             |
| Identity        | Use the same username onboarding for every sign-in method. Initials replace a missing or failed avatar. Provider avatars are removable; follow the [profile policy](product.md#usernames-and-avatars). Uploads and arbitrary avatar URLs are deferred.                                                                                             |

The [product non-goals](product.md#mvp-non-goals) apply to every screen. Do not add background AI play.

## Localization and copy

Route strings through the localization layer from the first component implementation. Domain/transport code supplies codes and data, not display prose. Translate complete messages with named placeholders; format dates, numbers, and currency through locale-aware formatters. Preserve chess/provider identifiers rather than translating them.

Write new copy from this contract and keep it in the catalog of the [module that shows it](architecture/browser.md#localization-and-tests). The [API catalog](../apps/api/src/locales/en.ts) owns server messages. Keep protected data and credentials out of diagnostic copy.

| Situation                          | What the reader needs                                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Model discovery                    | Distinguish an empty catalog, no search matches, an unsupported model and a failed request.                                                |
| Missing commentary or measurements | Name what is unavailable. Keep a reported zero distinct from missing data.                                                                 |
| Invalid AI output                  | Use the [retry labels](#game-state-and-recovery). For a technical loss, identify the losing color and explain the three invalid responses. |
| Provider interruption              | Explain the safe cause and available next action. Distinguish credential replacement from retrying a paused turn.                          |
| Existing game                      | Offer a way back to the authorized game and explain why another game cannot start.                                                         |

Copy should identify the condition and the useful next action. Avoid technical error dumps, claims of model understanding, or promises about provider response time. Allow at least 50% text expansion in review fixtures and complete wrap for long model identifiers.

## Accessibility and acceptance

Target WCAG 2.2 AA. Normal text requires at least [4.5:1 contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html); essential graphical/control indicators require [3:1 against adjacent colors](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Primary controls are at least 44px high; the standard's [minimum target-size guidance](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) also governs dense board/table interactions.

Never clip or cover focus. On board squares, focus stays distinguishable from selection on both square colors. Provide semantic landmarks and headings, labeled fields, accessible error associations, chart alternatives, and polite state announcements. No essential information depends solely on color, animation, dragging, hovering, or icons. `prefers-reduced-motion: reduce` removes movement and pulsing while a static activity label remains, including when the preference changes during a transition.

Review the following before accepting an implementation:

1. At 320, 390, 768, 1024, and 1440px, keep the full board and every primary action reachable without horizontal page scrolling. Check 200% text enlargement, mobile keyboards, long names, and translated-text expansion.
2. Operate setup, tabs, dialogs, board selection, castling, en passant, promotion/underpromotion, replay, and export by keyboard. Check focus return and reduced motion.
3. Distinguish attempt numbers, invalid outputs and automatic retries across provider pauses. Check refresh key loss, missing commentary/metrics, stale commands, human disconnects, checkmate, draws, technical loss, and aborted games.
4. Confirm identical-model matches remain distinguishable, both colors receive equal space, and a guest cannot see saved-key or room-creation controls as available actions.
5. Check each rendered screen against this contract and the [design system](design-system.md). Validate legal positions independently; visual appeal cannot excuse a wrong square or piece.
6. Run the configured formatting, lint, typecheck, test, and build baseline. Add or update tests for behavior changes and verify runtime accessibility and game correctness.

Record actual commands, results, the tested revision/environment, and retained evidence in the change summary, PR, or CI. Never include credential-bearing artifacts. Apply this contract to each delivered flow and track milestone completion only in the [roadmap](roadmap.md).

### Validation limits

- The redesigned interface has no automated end-to-end or browser performance coverage yet. Server and headless client tests cannot establish browser behavior.
- DOM semantics, focus tests and automated accessibility checks do not establish actual screen-reader speech or full accessibility conformance. Use the [physical browser release matrix](reference/testing.md#physical-browser-release-matrix) for reader checks through authentication, setup/recovery, board/promotion, rooms, dialogs, graph/table selection, history and export.
- Bundled engines, touch emulation, keyboard scrolling and root-text enlargement do not establish branded-browser or physical Safari/iOS/Android behavior, browser/OS zoom, on-screen keyboards or native swipe/scroll chaining. These require the physical release matrix for the candidate being accepted.
- Automated keyboard acceptance uses the Ubuntu 24.04 browser baseline. The pinned Windows WebKit port skips links during native Tab traversal, so Windows runs use the [matching Linux browser server](reference/testing.md#windows-browser-server). Real Safari keyboard preferences and platform behavior require physical checks.
- The [production lab budgets](reference/browser.md#responsive-layouts-and-performance-budgets) target Chromium desktop/touch emulation, initial bundle measurements, engine loading, sampled worker resources, 200-ply replay and injected lifecycle events. They do not establish device-wide memory use, low-memory phone behavior, OS background throttling, safe-area hardware or field-performance baselines.
- Token contrast alone does not establish rendered contrast. Check actual piece/square colors, board state and focus keylines, graph marks/text, control focus and disabled labels alongside axe and visual inspection. System color overrides and assistive display settings remain outside this coverage.

Update this section only when a coverage gap or verification boundary changes; do not append run logs.
