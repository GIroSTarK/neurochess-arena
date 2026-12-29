# Neurochess Arena design system

**Quiet** is the approved visual design for Neurochess Arena. [Phase 6](roadmap.md#phase-6--frontend-redesign) tracks implementation.

This guide owns visual roles and layout. Follow the [interaction contract](interaction.md) for behavior and accessibility and the [product specification](product.md) for rules and permissions. At the foundation step move token values to `apps/web/src/styles.css` and keep roles and usage here.

## Quiet

Give the board priority. Use one continuous surface, generous space and thin rules. Reserve filled surfaces for controls, choices and feedback. Keep decoration away from squares and text.

[ADR-0021](decisions/0021-frontend-rewrite.md) specifies one semantic theme, Manrope Variable with tabular figures for changing numbers, Lucide action icons and shadcn/ui on Base UI for general controls. The project owns the game components, chess pieces and brand.

## Fixed constraints

- **Equal seats.** Give White and Black equal space and prominence, even for identical models. Use a color disc and explicit label. Show provider and model as text with the same styling for every seat. Omit provider logos and brand colors throughout the MVP.
- **Accessibility.** Meet [contrast, focus, target and text expansion requirements](interaction.md#accessibility-and-acceptance) in both themes. Pair color with text, icons or shapes for status, selection and results. Keep essential instructions above caption size.
- **Responsive layout.** Design desktop first. Keep every flow usable on a phone at the acceptance widths.
- **Assets.** Self-host fonts, icons and artwork under the [licensing policy](licensing.md). Production blocks remote fonts and styles.

## Color

Default to dark. Use a sun or moon for the [theme switch](interaction.md#navigation-and-layout-changes). Keep the board palette fixed.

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

Use canvas text on foreground for primary actions. Foreground on sage fails text contrast in both modes. Use secondary text on hover because muted text falls below 4.5:1 on dark hover. Dividers are decorative. Use Strong edge wherever a boundary conveys meaning, including field outlines and the selected segment.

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

Center a shell up to 1360px wide with 3–4% side insets. Keep the [footer links](reference/browser.md#static-legal-pages) accessible below the content.

At 1125px, the header is about 63px tall. Leave 25px below its rule, then place a 518px square board and a 469px details column 56px apart. At 1440px the board grows to about 628px. Narrow the gap on smaller desktops and stack the columns when the available width falls below 700px or 43.75rem, whichever is larger.

### Navigation

Place the knight and wordmark together on the left. Open [navigation](interaction.md#navigation-and-layout-changes) in a compact popover on desktop and a modal sheet on narrow screens. Keep account access in navigation at every width.

On the right show session or game status, theme and the full-screen control when supported. At 320–390px and whenever space runs short, hide the wordmark as needed. Keep the knight, status and theme visible. Let the header grow to fit longer labels.

### Non-game pages

Center authentication, onboarding, status and error pages in a single column. Use a wider column for Account, Provider keys and History, grouping related settings or list entries under headings. Stack related controls in reading order on narrow screens. Choose widths and spacing within these guidelines and the [shared spacing scale](#space-and-shape).

### AI setup

Show the standard position on the left. Reserve the player rows so the board and primary action stay in place through Start. Center **Start game** below the board. In AI versus AI, place the [delay selector](interaction.md#delay-between-moves) beside it. In AI versus human, leave Start game centered on its own.

On the right, start with the mode switch. For AI versus AI, follow it with equal White and Black sections, White first. For [AI versus human](interaction.md#ai-setup), put the human color choice above one AI section labeled with the opposite color. Keep White before Black in the choice. In one column keep this order and put setup and Start before the board preview.

- Pair Provider and Model at 390px and above, stacking as needed. Float results over the form with full identifiers and a check beside the selection.
- Group key source, masked key, reveal, lifetime hint and **Load models**. Keep **Advanced** inside each AI seat. Show [guest saving guidance](interaction.md#ai-setup) once below the form.

### Live play and replay

Place the far player above the board, the near player below and the turn beside the active player. Put live controls below the players. In [replay](interaction.md#replay) center **Play** between **Previous move** and **Next move**. Place [**Flip board** and **Keyboard help**](interaction.md#board) together below the primary controls. On phones show the board, players and controls before details. At 390px the board is about 360px wide.

Follow the [mode matrix](interaction.md#game-screens) for the details column.

- **AI games.** Use three segments in order — Commentary, Moves, Statistics. For two models split Commentary into equal sections with a rule between them. Against a human show a single AI entry.
- **Commentary.** Align model identity with move notation. Place the explanation above latency, tokens and estimated cost. Show [full text](interaction.md#commentary) in the shared dialog.
- **Statistics.** Align White and Black in [metric rows](interaction.md#statistics-and-events). Show only the AI color against a human. When columns no longer fit, stack color-labeled values under each metric. Place game totals below the comparison, followed by an expandable **Events** section inside Statistics.
- **Human rooms.** Show the move list directly, without a tab strip.
- **All modes.** Keep the Stockfish score, favored side, status and graph below the details, outside the panels. Keep [evaluation details and the text or table alternative](interaction.md#stockfish-analysis) accessible.

Plot a thin sage trace from −5 pawns at the bottom to +5 at the top. Keep the scale fixed and linear with a dashed zero line at the center. Mark off-scale scores with outward arrows at the corresponding edge. Place mate markers separately above or below the plot for White or Black respectively. Break the trace at mate and missing samples. Mark the selected ply with a circle and halo. At a gap, place it on the move axis so it cannot be mistaken for a score.

## Controls and feedback

Aim for 48px fields and buttons, at least 44px for primary actions. Use one high-emphasis action per region and utility icons around 18–22px. Mark selection with a filled segment, strong edge and heavier text. Mark a chosen option with a check. Keep the 2px sage focus outline separate with 3px clearance.

Reserve room for loading labels and activity. Place errors beside fields and interruptions beside game controls, keeping the board visible. Follow the [control contract](interaction.md#control-behavior) for disabled states, interaction and recovery.

## Board

![Quiet pieces in both colors and the solid knight brand mark](assets/quiet-pieces.svg)

The [Quiet SVG source](assets/quiet-pieces.svg) preserves the seven original symbols shared by the approved game and setup mockups of 2026-12-22. Use the six piece symbols (`cq-p`, `cq-r`, `cq-n`, `cq-b`, `cq-q`, `cq-k`) at the full square size with their 65 × 65 viewBox. Reserve `cq-logo` for the brand. The preview shows both colors. Keep the paths and use theme roles for the outlines, incisions and pupils.

The king has a cross, the queen a five-point crown, the bishop a diagonal cut and the knight a left-facing profile.

Use pale stone (`#d7dbd1`) and sage (`#839c8c`) squares. Outline ivory pieces (`#e2e1dd`) in charcoal (`#353736`) because ivory alone fails 3:1 on both. Give charcoal pieces pale internal strokes. Inset ranks at the upper left and files at the lower right of edge squares. Use dark ink (`#232c28`) for coordinates and interaction marks, including on highlighted squares.

| State             | Mark                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Last move         | Pale gold origin (`#e6ddaa`) and deeper gold destination (`#efde8c`), with a small origin ring and destination corner marks |
| Check             | Coral square (`#f4a18a`), dark red ring (`#8b3426`) with a coral gap around the king and visible “In check” text            |
| Selection         | Solid inset square outline                                                                                                  |
| Legal destination | Center dot on an empty square for a non-capture                                                                             |
| Capture           | Four short arcs around the occupied square                                                                                  |
| En passant        | Four capture arcs around the [empty destination](interaction.md#board). Leave the center clear.                             |
| Keyboard focus    | 3px dark green outline (`#173733`) inset 4px with an ivory backing, visible alongside selection and check                   |

Where marks overlap, use the check fill over the last-move fill and keep the last-move shape. Draw selection and focus on separate insets, with focus outermost. Keep capture arcs, check ring and coordinates legible inside them.

## Motion

Use `motion-safe:` for CSS and follow the same preference in Motion for React. Reduced motion applies the final state immediately, even mid-transition.

- Transition field and button colors over 140–145ms without shifting layout.
- Animate the evaluation marker and accepted or replayed moves over 160ms with ease-out. A new move interrupts movement. Telemetry updates keep the board still.
- A loading icon may rotate once per 1.2 seconds beside a persistent label.

## Theme and component rules

Follow [ADR-0008](decisions/0008-tailwind-css-presentation.md) and [ADR-0021](decisions/0021-frontend-rewrite.md#stack).

- Use semantic theme roles. Keep the default Tailwind palette, type scale and breakpoints disabled. Define new colors, sizes and breakpoints in `styles.css`, the only stylesheet. Limit `@utility` to visual primitives markup cannot express. Do not add component classes.
- Define shared variants with Class Variance Authority. Compose components on pages. Add `cva` and `cn` to Prettier's `tailwindFunctions`.
- Add shadcn/ui primitives individually. Map colors and sizes to the theme. Register custom names with `tailwind-merge` to avoid dropping a `text-*` size as a conflicting color.
- Preserve opacity where contrast matters. Clip decoration on a separate non-interactive layer to protect content, focus and pointer targets.
- Follow the [production CSP](architecture/browser.md#production-csp) when integrating components that generate styles.

## Storybook

Show every state of shared and game components using synthetic data. Review and update stories alongside components. Reuse them in Vitest Browser Mode. Exclude Storybook from production.
