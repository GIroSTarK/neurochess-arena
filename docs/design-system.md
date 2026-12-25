# Neurochess Arena design system

**Quiet** is the approved visual design for Neurochess Arena. [Phase 6](roadmap.md#phase-6--frontend-redesign) tracks implementation.

## Purpose and authority

This guide defines color, typography, spacing, shape, motion, layout and component states. The [interaction contract](interaction.md) owns behavior and accessibility. The [product specification](product.md) owns game rules and permissions.

The values below define Quiet until the foundation step. At that step, move the token values into `apps/web/src/styles.css` and keep only roles and usage here.

## Quiet

On desktop, keep the header, board, player rows and main action in place as a match starts. Use one continuous surface, generous space and thin rules between sections. Reserve filled surfaces for controls, choices and feedback.

[ADR-0023](decisions/0023-frontend-rewrite.md) specifies one semantic theme, Manrope Variable with tabular figures for changing numbers, Lucide action icons and shadcn/ui on Base UI for general controls. The project owns the game components, chess pieces and brand.

## Fixed constraints

- **The board comes first.** Pieces are conventional, recognizable at a glance and readable on both square colors. Decoration stays off the board and away from text people read.
- **Both seats are equal.** White and Black get the same space and prominence, including in a match between identical models. Provider branding never identifies a seat.
- **Contrast, focus and target sizes** meet the [accessibility contract](interaction.md#accessibility-and-acceptance) in every state and on every surface. Calm colors do not lower these limits.
- **Color is never the only cue.** Status, selection and results also use text, an icon or a shape.
- **Text can grow.** Layouts survive 200% text, translations 50% longer than English and long model identifiers. Essential instructions never use the smallest text size.
- **Motion is optional.** CSS transitions and animations use `motion-safe:` variants. Motion for React follows the same preference and reacts when it changes. The interface stays clear without either.
- **Desktop comes first, and every flow works on a phone.** Use the widths from the [acceptance checklist](interaction.md#accessibility-and-acceptance).
- **Assets are self-hosted.** Fonts, icons and images ship with the app under a license that fits the [licensing policy](licensing.md). The production content security policy blocks remote fonts and styles.

## Color

Dark is the default. The header’s sun or moon switches between dark and light. The board keeps its colors in both.

| Role                | Dark                  | Light                 | Use                                                  |
| ------------------- | --------------------- | --------------------- | ---------------------------------------------------- |
| Canvas              | `#2c2d2e`             | `#f5f5f0`             | Page, header, board surround and dialogs             |
| Foreground          | `#dededb`             | `#232c28`             | Names, commentary, scores and primary button fill    |
| Secondary text      | `#bdc4bf`             | `#47554f`             | Labels, notation, depth and icons                    |
| Muted text          | `#acb5b1`             | `#53605a`             | Hints and secondary measurements                     |
| Divider             | `#3f4445`             | `#d4d8cf`             | Decorative rules between sections                    |
| Strong edge         | `#909b95`             | `#737e78`             | Control boundaries, selection and chart baseline     |
| Recessed surface    | `#36393a`             | `#e8ebe5`             | Segmented control track and secondary controls       |
| Selected surface    | `#414445`             | `#fbfcf7`             | Active segment                                       |
| Field / popup       | `#36393a` / `#383b3c` | `#fdfdfa` / `#ffffff` | Inputs and model results                             |
| Hover               | `#484c4c`             | `#e5e9e5`             | Interactive rows and secondary actions               |
| Sage                | `#a6c6b0`             | `#326149`             | Focus, links, active indicators and evaluation trace |
| Turn text / fill    | `#c0dfcb` / `#36473d` | `#28553c` / `#d9e9dc` | Moves first, side to move and selected move          |
| Warning text / fill | `#ffc6aa` / `#50362f` | `#873616` / `#f7e5da` | Interrupted play and corrective guidance             |
| Apricot             | `#f0a882`             | `#aa5027`             | Claude mark alongside the model name                 |

Use canvas text on foreground for primary actions. Foreground on sage fails text contrast in both modes. Use secondary text on hover because muted text falls below 4.5:1 on dark hover surfaces. Dividers and the preview field edges (`#555b5b` dark, `#b8c1bc` light) fall below 3:1. Use the strong edge wherever a boundary carries meaning.

## Typography

Use relative sizes and let rows grow. The table gives targets at 1125px. Body text scales from about 15px on a phone to 18px on a wide desktop.

| Role       | Size    | Weight  | Use                                                            |
| ---------- | ------- | ------- | -------------------------------------------------------------- |
| Caption    | 12–13px | 500–550 | Metadata and secondary measurements                            |
| Label      | 14px    | 550–650 | Field labels, hints, seat color and chart axes                 |
| Body       | 16px    | 500–600 | Options, values, moves and instructions                        |
| Emphasis   | 16px    | 690–790 | Actions, selected tabs and model names                         |
| Heading    | 20–22px | 740–790 | Seat headings, score and the first word of the brand           |
| Commentary | 21px    | 525     | Model explanations, 1.53 line height and lines up to 20em wide |

Use roughly 1.45 line height for body copy and 1.3 for short controls. Keep commentary larger than telemetry, about 17px on a phone and 23px on a wide desktop.

## Space and shape

Use a 4px spacing scale. Allow 8–12px between related labels and icons, 12–16px between fields and 20–24px between groups. Use 1px rules. Round fields and selected segments by about 12px, the board and tab track by 16px and dialogs by 18px. Use fully rounded ends for the primary action and turn label. Only floating lists and dialogs need a soft shadow.

## Layout

Center a shell up to 1360px wide with 3–4% side insets. The knight and wordmark on the left open navigation. Keep account access available at every width. Put session or game status, theme and full-screen controls on the right.

At 1125px, the header is about 63px tall. Leave 25px below its rule, then place a 518px square board and a 469px details column 56px apart. At 1440px the board grows to about 628px. Narrow the gap on smaller desktops and stack the columns when the available width falls below 700px or 43.75rem, whichever is larger.

### AI setup

Show the standard position on the left. Center **Start game** below the board between the delay selector and more options. On the right, place the mode switch above equal White and Black sections, White first. In one column, put setup and start controls before the board preview.

Give each seat a color disc, label and collapsed **Advanced** control. Pair Provider and Model at 390px and above, stacking them when needed. Search results float over the form with full model identifiers and a check beside the selected row. Keep the key source, masked key, reveal control, lifetime hint and **Load models** together for each seat. Show [guest saving guidance](interaction.md#ai-setup) once below both.

### Live play and replay

Put the far player above the board and the near player below it. Pair each model name with a disc and explicit color. Show the turn beside the active player. Place live controls below the players. In replay, center **Play** between the previous and next move buttons. On a phone, put the board, players and controls before the details. At 390px the board is about 360px wide.

In AI games the right column has a segmented strip for Commentary, Moves and Analysis. Open on [Moves](interaction.md#game-screens) and keep Events accessible. Separate the two equal commentary entries with a rule. Align model identity with move notation, then show the explanation above latency, tokens and estimated cost.

Keep the Stockfish score, favored side and analysis state visible below the panel. Use a thin sage trace, a dashed zero line and a circular marker with a halo for the selected ply. Leave missing samples as gaps. Keep the [text alternative and evaluation details](interaction.md#stockfish-analysis) available.

## Controls and feedback

Aim for 48px fields and buttons, with at least 44px for primary actions. Use one high-emphasis action per region. Keep secondary actions quiet and utility icons around 18–22px. Use a filled segment and heavier text for selection, a check for a chosen option and a separate 2px sage focus outline with 3px clearance. Hover and press change the surface without shifting content.

Keep disabled labels readable and explain the prerequisite nearby. Reserve room for a loading label and activity icon. Keep field errors with the input. Show an interruption beside game controls with an icon, cause and recovery action while retaining the board. Follow the [control state contract](interaction.md#control-behavior) for keyboard and touch behavior.

## Board

![Quiet pieces in both colors and the solid knight brand mark](assets/quiet-pieces.svg)

The [Quiet SVG source](assets/quiet-pieces.svg) preserves the seven original symbols shared by the approved game and setup mockups of 2026-12-22. Use the six piece symbols (`cq-p`, `cq-r`, `cq-n`, `cq-b`, `cq-q`, `cq-k`) at the full square size with their 65 × 65 viewBox. Reserve `cq-logo` for the brand. The preview shows both colors. Keep the paths and use theme roles for the outlines, incisions and pupils.

The king has a cross, the queen a five-point crown, the bishop a diagonal cut and the knight a left-facing profile.

Use pale stone (`#d7dbd1`) and sage (`#839c8c`) squares. Outline ivory pieces (`#e2e1dd`) in charcoal (`#353736`) because ivory alone fails 3:1 on both. Give charcoal pieces pale internal strokes. Inset ranks at the upper left and files at the lower right of edge squares. Use dark ink (`#232c28`) for coordinates and interaction marks, including on highlighted squares.

| State             | Mark                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Last move         | Pale gold origin (`#e6ddaa`) and deeper gold destination (`#efde8c`), with a small origin ring and destination corner marks |
| Check             | Coral square (`#f4a18a`), dark red ring (`#8b3426`) around the king and visible “In check” text                             |
| Selection         | Solid inset square outline                                                                                                  |
| Legal destination | Center dot on an empty square                                                                                               |
| Capture           | Four short arcs around the occupied square                                                                                  |
| Keyboard focus    | 3px dark green outline (`#173733`) inset 4px with an ivory backing, visible alongside selection and check                   |

## Motion

Transition field and button colors over 140–145ms. Animate the evaluation marker and piece movement over 160ms with ease-out. Start piece movement only on an accepted move or a replay step. The next move interrupts the animation. Keep the board still during telemetry updates. A loading icon may rotate once per 1.2 seconds beside a persistent label. With reduced motion, apply the final state immediately, including when the preference changes mid-transition.

## Theme and component rules

[ADR-0008](decisions/0008-tailwind-css-presentation.md) and ADR-0023 govern the implementation.

- Components use semantic roles such as `bg-surface`. The default Tailwind palette stays disabled, so a new color, size or breakpoint starts in the theme.
- `styles.css` is the only stylesheet. Register an `@utility` only for a visual primitive that markup cannot express, and do not add component classes.
- Shared components describe their variants with Class Variance Authority. Pages compose these components instead of repeating utility strings. Prettier sorts classes inside `cva` and `cn` calls too, so list both in its `tailwindFunctions`.
- Add shadcn/ui components one at a time. Each arrives with its own role names and text sizes, so map them to the theme before using it.
- Register custom theme names, such as text sizes, in the class merge helper. `tailwind-merge` otherwise reads an unknown `text-*` size as a color and can drop one of the two.
- Keep colors opaque where contrast depends on them. Opacity on a parent also weakens its text, icons and borders.
- Put decorative clipping on a separate non-interactive layer, so it cannot cut off content, focus rings or pointer targets.
- Some libraries insert styles that production blocks. Apply the [defaults to change](architecture/browser.md#library-defaults-to-change) when adding them.

## Storybook

Storybook shows every shared and game component in all its states, with synthetic data. Review components there, and update their stories in the same change. The same stories run as component tests in Vitest Browser Mode. Storybook is a development tool and never ships with the app.
