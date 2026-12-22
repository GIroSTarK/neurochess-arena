# Neurochess Arena design system

**Status:** The direction is chosen and called Quiet. Its palette, sizes, motion and piece set are open. [Phase 6](roadmap.md#phase-6--frontend-redesign) settles them before any screen is built.

## Purpose and authority

This guide owns how the product looks: color, typography, spacing, shape, motion, layout and the visual states of components. The [interaction contract](interaction.md) owns how it behaves. The [product specification](product.md) owns what it does.

Token values live in [`apps/web/src/styles.css`](../apps/web/src/styles.css). This guide explains when to use each role and why. Do not repeat the values here, because two copies drift apart.

The previous direction, version 1.9 “refined sci-fi”, is in Git history at commit `67b790a`. It is neither a requirement nor a starting point. Its tokens stay in `styles.css` only until the foundation step replaces them.

## Direction

Quiet is minimal. It uses calm colors, a readable board and smooth motion.

[ADR-0024](decisions/0024-frontend-rewrite.md) already fixes these parts:

- **Typeface:** Manrope Variable for all text, with tabular figures for numbers that change.
- **Icons:** Lucide for interface actions. Chess pieces and the brand are drawn separately.
- **Components:** shadcn/ui on Base UI for general controls. Game components are written in the project.
- **Theme:** one semantic theme.

## Fixed constraints

- **The board comes first.** Pieces are conventional, recognizable at a glance and readable on both square colors. Decoration stays off the board and away from text people read.
- **Both seats are equal.** White and Black get the same space and prominence, including in a match between identical models. Provider branding never identifies a seat.
- **Contrast, focus and target sizes** meet the [accessibility contract](interaction.md#accessibility-and-acceptance) in every state and on every surface. Calm colors do not lower these limits.
- **Color is never the only cue.** Status, selection and results also use text, an icon or a shape.
- **Text can grow.** Layouts survive 200% text, translations 50% longer than English and long model identifiers. Essential instructions never use the smallest text size.
- **Motion is optional.** CSS transitions and animations use `motion-safe:` variants. Motion for React follows the same preference and reacts when it changes. The interface stays clear without either.
- **Desktop comes first, and every flow works on a phone.** Use the widths from the [acceptance checklist](interaction.md#accessibility-and-acceptance).
- **Assets are self-hosted.** Fonts, icons and images ship with the app under a license that fits the [licensing policy](licensing.md). The production content security policy blocks remote fonts and styles.

## Settling the details

Settle them with HTML mockups of one screen: a live AI versus AI game at 1440px and 390px. It is the flagship screen, it contains most of the components and it has the most information to fit around the board. Make two or three variants of Quiet that differ in composition, not only in color. Mockups are throwaway and stay outside `apps/web/src`.

Use the same realistic content in every variant:

- a middlegame position with the last move marked and one side in check;
- two long model names from different providers;
- the latest commentary from both models;
- an evaluation, latency, tokens and cost, with one cost unavailable;
- the same screen paused after a provider failure.

A viewer should see at a glance whose turn it is, who stands better and how each model explained its last move. The owner chooses a variant. Check it on AI setup, which is mostly forms and lists, then record the answers here and remove this section.

| Section         | Open questions                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| Color           | Light, dark or both; the purpose of each semantic role; the pairs that fail contrast                    |
| Typography      | The size scale, weights and the role of each size                                                       |
| Space and shape | Spacing, corners, borders and elevation                                                                 |
| Layout          | The shell, page widths, the composition of the game screen and the width at which it changes            |
| Components      | Variants and visual states                                                                              |
| Board           | Square and piece colors, the piece set, and marks for selection, targets, captures, last move and check |
| Motion          | What moves, for how long and what replaces it under reduced motion                                      |

## Theme and component rules

[ADR-0008](decisions/0008-tailwind-css-presentation.md) and ADR-0024 set these rules:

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
