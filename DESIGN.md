---
name: daily-drip
description: A squared Halo stage where a 25-slot wishlist board, today's shop and every skin's own colours meet.
colors:
  accent: "#cba6f7"
  halo-1: "#fab387"
  halo-2: "#f5c2e7"
  halo-3: "#cba6f7"
  spark: "#94e2d5"
  gold: "#f9e2af"
  danger: "#f38ba8"
  ground: "#1e1e2e"
  ground-sunken: "#181825"
  ground-deep: "#11111b"
  surface: "#313244"
  ink: "#cdd6f4"
  ink-muted: "#a6adc8"
  on-halo: "#11111b"
  line: "#45475a"
  line-strong: "#6c7086"
  glass-fill: "#232334d6"
  glass-edge: "#f5e0dc29"
typography:
  display:
    fontFamily: "Bricolage Grotesque, Geist, sans-serif"
    fontSize: "clamp(40px, 3.4vw, 80px)"
    fontWeight: 800
    lineHeight: 0.9
    letterSpacing: "-0.035em"
  display-stage:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(48px, 5vw, 96px)"
    fontWeight: 800
    lineHeight: 0.92
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(34px, 2.6vw, 64px)"
    fontWeight: 800
    lineHeight: 0.95
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "23px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "24px"
    fontFeature: "tnum"
  body-strong:
    fontFamily: "Geist, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: "18px"
  input:
    fontFamily: "Geist, sans-serif"
    fontSize: "18px"
    fontWeight: 500
    lineHeight: "24px"
  label:
    fontFamily: "Geist Mono, monospace"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "16px"
    letterSpacing: "0.08em"
  count:
    fontFamily: "Geist Mono, monospace"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.06em"
  ui:
    fontFamily: "Geist, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: "16px"
  input-phone:
    fontFamily: "Geist, sans-serif"
    fontSize: "16px"
    fontWeight: 500
    lineHeight: "24px"
  ui-compact:
    fontFamily: "Geist, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: "16px"
  headline-phone:
    fontFamily: "Bricolage Grotesque, Geist, sans-serif"
    fontSize: "30px"
    fontWeight: 800
    lineHeight: 0.95
    letterSpacing: "-0.035em"
  display-stage-phone:
    fontFamily: "Bricolage Grotesque, Geist, sans-serif"
    fontSize: "clamp(36px, 9vw, 56px)"
    fontWeight: 800
    lineHeight: 0.95
    letterSpacing: "-0.035em"
  numeral-slot:
    fontFamily: "Bricolage Grotesque, Geist, sans-serif"
    fontSize: "clamp(18px, 1.3vw, 26px)"
    fontWeight: 800
    lineHeight: 1
rounded:
  none: "0px"
  r: "3px"
spacing:
  gap: "6px"
  pad: "clamp(14px, 1.6vw, 32px)"
  inset: "22px"
  card: "18px"
  tile: "12px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.r}"
    padding: "0 16px"
    height: "40px"
  button-hover:
    backgroundColor: "{colors.line}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.danger}"
    rounded: "{rounded.r}"
    padding: "0 16px"
    height: "40px"
  button-want:
    backgroundColor: "{colors.halo-1}"
    textColor: "{colors.on-halo}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.r}"
    padding: "0 26px"
    height: "54px"
  segment:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.none}"
    padding: "0 16px"
    height: "40px"
  segment-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground-deep}"
  tab:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.none}"
    padding: "0 8px"
    height: "42px"
  tab-current:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground-deep}"
  search-field:
    backgroundColor: "{colors.ground-deep}"
    textColor: "{colors.ink}"
    typography: "{typography.input}"
    rounded: "{rounded.r}"
    padding: "0 8px 0 18px"
    height: "58px"
  panel:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
  tile:
    backgroundColor: "{colors.ground-sunken}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "{spacing.tile}"
  tile-hover:
    backgroundColor: "{colors.surface}"
  slot:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "14px"
  slot-hit:
    backgroundColor: "{colors.halo-1}"
    textColor: "{colors.on-halo}"
    rounded: "{rounded.none}"
  rarity-chip:
    textColor: "{colors.ink-muted}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
  toast:
    backgroundColor: "{colors.glass-fill}"
    textColor: "{colors.ink}"
    rounded: "{rounded.r}"
    padding: "12px 20px"
---

# Design System: daily-drip

## Overview

**Creative North Star: "The Lit Cabinet"**

The page is a dark collector's cabinet standing in a slow, warm light. Behind everything, the Halo (Enhalation Mocha's five drifting lights on ground-deep, under grain) breathes on one small canvas; on top of it sit solid, squared pieces of material: the console, the 25-slot board, the tiles. The skins are the only things allowed to be colourful on their own terms. Each card is washed and rimmed in its skin's own three colours, hovering a card sends a wave of that skin's light across the room from where the card sits, and opening a skin puts it on a stage lit by its colours, ringed by a contour aura drawn from its silhouette.

Loudness is rationed. Chrome is neutral Mocha (ground, surface, line, ink); mauve says "yours"; the warm-core gradient with grain and glow says "in today's shop". Geometry is hard and precise, squarer than the owner's default Enhalation: panels, tiles and slots have no radius at all, controls have 3px. Depth comes from 1px inset rims and a few blurred, colour-tinted glows, never from borders or offset shadows. Glass appears once, on the floating toast.

Density follows the screen. A phone gets one stacked column and a two-wide board; a laptop gets a sticky console beside the board; an ultrawide gets the three-column spread (search, board, today's shop) with the board stretched to fill the height. Motion is spring-driven and interruptible, and every travelling effect has a reduced-motion and a light-mode (dropped frames) fallback.

**Key Characteristics:**
- Halo backdrop with grain, solid squared material on top, glass only for what floats.
- Every skin card wears its own colours (wash, rim, hit gradient, stage light, aura).
- One warm-core lamp per meaning: today's hits on the board and in today's shop, and the stage's wishlist button.
- Bricolage Grotesque 800 for names and numbers that matter, Geist for reading, Geist Mono for labels, counts and timers.
- Apple-style springs (duration + bounce), 24ms list cascades, a 3px lean toward the pointer.

## Colors

Catppuccin Mocha neutrals as the room, the Enhalation halo trio as the only house colours, and each skin's own palette as the content colour.

### Primary
- **Mauve Accent** (`accent`, same value as `halo-3`): marks what is yours or chosen: the 2px inset rim and filled heart of a wishlisted tile, the "watch this name" link, the search field's focus rim, the 4px focus ring, text selection, the fact bars in statistics, and the hover colour of an empty slot's plus.

### Secondary
- **Warm Core Peach** (`halo-1`) and **Halo Pink** (`halo-2`): together they are the warm core. As a 115deg gradient (peach, pink at 50-55%, back to peach, 220% wide) with grain on top they fill today's hits and the stage's wishlist button; as a 90deg gradient they fill set-progress bars, and mixed square by square (peach first, pink last) they light the countdown's hours. Peach alone marks the countdown's seconds in the final minute, the caret, the sound toggle when on, and discount numbers in the night market.

### Tertiary
- **Spark Teal** (`spark`): one job, the "owned" flag (text, 10% fill, 40% rim). It is also the Halo's small fifth light.
- **Danger Rose** (`danger`): the full board count, the remove-slot hover, the toast's error text, settings warnings and the danger button.

- **Gold** (#f9e2af): only the agent card's match badge (top of its gradient) and the role line on the show-off stage; never text on the page.

### Neutral
- **Ground** (`ground`): panels, board slots, small solid controls (stage close, play, player chips).
- **Ground Sunken** (`ground-sunken`): result and shop tiles at rest.
- **Ground Deep** (`ground-deep`): the page behind the Halo, the search field, progress tracks, the video frame, text on ink-filled selections.
- **Surface** (`surface`): hover fill for tiles, tabs (via the pill) and the clear button; the default button fill.
- **Ink** (`ink`) and **Ink Muted** (`ink-muted`, 7.4:1 on ground): reading text and secondary text. Ink also fills the selected tab, segment and player chip.
- **On Halo** (`on-halo`): text on warm-core fills.
- **Line** (`line`) and **Line Strong** (`line-strong`): 1px inset rims; line for material at rest, line-strong for interactive rims (fields, segments, buttons) and hover.
- **Glass Fill / Glass Edge**: the toast only.

### Named Rules
**The Skin Lends Its Colour Rule.** Every skin card carries its picture's three colours as `--s1..--s3`: a radial wash (s1 at 24%, s2 at 16%) over its dark fill and a rim mixed 32% s1 into line. When it is a hit, the same colours replace peach and pink in the warm-core gradient. If the first two colours average below 0.2 relative luminance, the card's text flips from on-halo to ink.

**The One Lamp Rule.** The warm-core fill (gradient, grain at 0.14, halo glow) means "in today's shop" on cards and "add to the wishlist" on the stage. Nothing else gets it; progress bars borrow the gradient without grain or glow.

**The Mauve Means Mine Rule.** Mauve marks the visitor's own choices and keyboard focus. It is never a decorative fill.

## Typography

**Display Font:** Bricolage Grotesque ExtraBold (with Geist, sans-serif)
**Body Font:** Geist 400/500/600 (with system-ui, sans-serif)
**Label/Mono Font:** Geist Mono 400/600 (with monospace)

**Character:** A loud, tightly tracked grotesque for names and the numbers people check (board count, reset countdown, collection fractions), set against a calm, neutral text face; the mono carries every small label, so data reads like a readout.

### Hierarchy
- **Display** (800, clamp 40-80px, 0.9, -0.035em): the page title; the countdown's digits use the same voice at clamp 52-112px (30px on short screens). 34px on phones.
- **Display Stage** (800, clamp 48-96px, 0.92, -0.04em): a skin's name on its stage, two lines reserved so the controls below never move; clamp 36-56px on a phone sheet.
- **Headline** (800, clamp 34-64px, 0.95, -0.035em): section headings, with a soft dark text shadow for legibility over the Halo; 30px on phones.
- **Title** (800, 23px, 1.1, -0.015em): skin-line names in results and collection sets; today's shop heading at clamp 24-34px; the 2x2 slot's name at clamp 22-36px.
- **Body** (400, 14px/24px, tabular numerals everywhere): running text and notes.
- **Body Strong** (600, 14px/18px): skin names on tiles, buttons, settings labels; board slot names at clamp 13-17px, one line with an ellipsis (a cell under 150px wraps the name at 13px instead).
- **Input** (500, 18px/24px): the search field; **Input Phone** (16px) on phones, the size that keeps iOS from zooming in on focus.
- **Label** (Geist Mono 600, 11px/16px, 0.06-0.1em): headers, slot numbers, overlines and flags; uppercase with 0.08-0.1em for overlines, rarity chips and flags, sentence case with 0.06em for headers and countdown labels.
- **Count** (Geist Mono 600, 14px, 0.06em): the n/25 counter's caption and fractions beside a Bricolage numeral.
- **UI** (Geist 600, 13px/16px): tabs, the pager's next button and the watch action; **UI Compact** (12px) for the tabs on phones; a small board cell's wrapped name.
- **Numeral Slot** (Bricolage 800, clamp 18-26px): an empty board slot's number.

### Named Rules
**The Number Is Display Rule.** A number the visitor came to check is set in Bricolage 800; its unit or caption sits beside it in Geist Mono or at 0.42em in ink-muted.

**The Mono Is Data Rule.** Geist Mono is for counts, timers, sizes, rarity and section labels. It is never used for running text or headings.

## Layout

The page is a grid that changes with its own width. Below 1200px: one column, console (with a sticky head) over the board over today's shop, results capped at 70vh; the page scrolls. From 1200px: console at minmax(400px, 34%) on the left with today's shop under it; the board fills the rest. From 2400px, the spread: search, board and today's shop in three columns (minmax(560px, 26fr), 52fr, minmax(420px, 22fr)), centred within 2950px. Below the spread, live results replace today's shop only while the visitor types.

**One screen.** From 1200px wide and 600px tall, the page is exactly the window and never scrolls. Every column runs the window's height; today's shop takes its column's spare height and its offers grow or shrink with it (when the panel is under 330px tall, the four offers become rows with the picture on the left); the countdown and the console keep their natural size, and both tighten below 820px of height. Every section fits this frame: stats lays out as the chart over the table, then the two lists side by side, with the chart taking the height the rest leave. A list longer than its box (the collection, everyone's shops, search results, the agent roster, the guide) turns pages instead of scrolling. Pages are filled first-fit: each takes, in order, every remaining item that still fits, so an item too big for the space left is passed over for a smaller one after it instead of leaving a hole. A collection line's tiles take columns that divide them evenly (twelve over two rows are 6 + 6). The agent portraits size themselves to fill the roster (54-220px). The night market's six offers sit in 3 or 6 columns.

**The empty-space rule.** No panel holds a hole: the largest empty rectangle inside a framed panel stays under 25% of it, and a one-screen page's under 30% of the window (measured with the responsive layout audit's `void` check, at every size from a 360px phone to a 3440px ultrawide). Content grows into the space first; a panel whose content can't grow shrinks to it; empty wishlist slots are the one deliberate exception (`data-audit-space`).

**The thing in the walls.** Behind every panel, over the halo, a live fluid runs: Rayleigh–Bénard convection (a hot floor under cold fluid erupting in plumes; Boussinesq equations, semi-Lagrangian advection, an FFT and tridiagonal Poisson solve), our own implementation of the method Alistair Roberts's Blackbody page popularised. The panels are opaque, so it shows only in the gaps, pressing at the cracks like something that got in. It changes form every minute or so, after the Blackbody gallery's techniques and kinda-frame's ports of them: isotherms (contours of temperature), drifters (particles carried by the current, fading trails), streamlines (the current's paths as strands) and ridgelines (stacked horizons lifted by the heat, drawn back to front, each hiding those behind). It has a mind of its own: heat gathers under the pointer, it lunges with a sudden swirl now and then, and every minute or so it writes a line into the biggest empty gap (letters pulled hot, the space around them cold, so the lines trace them; held a few seconds, then the plumes tear them apart). Its lines are its own voice, in English, some reading the page (hours to the reset, skins owned, the tab you're on). Type "hello", "let me out" or "shift" outside a text box and it answers. Cool colours only (ink-muted through accent to spark teal), additive, hairline. In a worker on an OffscreenCanvas, 30 fps, about 4 ms a frame at the widest grid; pauses in hidden tabs; one still frame with reduced motion or in light mode.

**The collection's wiring.** The gaps a ragged page of skin lines leaves carry meaning instead of decoration: every line is cabled from its panel's top right, down the gutter beside it, to a power bus along the bottom that ends in a terminal counting complete lines (`3/7`). A complete line is powered (its cable in the warm core, a current running down it); an incomplete one is a dead wire in the rule colour. The cables run behind the panels, so they show only in the gaps, like cables behind furniture. Each page lays its narrow lines first so they share rows. One screen only; the current stands still in light mode and with reduced motion.

The board is a grid of square cells with dense packing. Below one-screen size it is container-queried: 2 columns by default, then 4, 5, 6, 7, 8, 9 at board widths of 520, 760, 960, 1120, 1280 and 1560px, rows as tall as a column is wide. In one-screen mode the page picks the fewest columns whose square cells fit the 25 slots in the board's height, then stretches the rows to meet the bottom edge, up to 1.3x the column width. A cell under 150px wide shows the rarity as its colour square only and lets the name wrap; a cell under 130px tall drops its weapon line. A hit takes 2x2, an Ultra or Exclusive skin or a watched name takes 2x1, everything else 1x1; numbered empty slots fill up to 25, and the empty slots in the last row share its leftover width (one alone shares the row above's), so the board closes into a rectangle. On a phone one row of empty slots is shown.

Spacing has two scales. Between pieces of material: the gap (6px), so the board and tile grids read as one mosaic. Around and inside the page: the pad (clamp 14-32px) between columns and sections, 22px inside the console and today's shop, 18px inside cards and settings rows, 12-14px inside tiles and slots. Phones (600px and below) tighten to 10px page padding and 14px insets.

The stage is a fixed two-column grid (minmax(0, 1.6fr) and minmax(380px, 1fr)), centred in the window, both columns starting at the same line. The left column holds the biggest media there is: the preview video with the level picker under it, or, when a skin has no video, its picture as the showcase. The right column holds the picture with its aura, the name, then the line and weapon under it, the actions and who has it today. In video mode the level picker's room is held from the start, so nothing moves when it loads. Below 900px or on a coarse pointer it becomes one scrolling sheet with the wishlist button pinned at the bottom under the thumb.

## Elevation & Depth

Depth is mostly tonal and rimmed: material sits on the Halo as solid fills (ground-deep, sunken, ground, surface, from back to front) outlined by a 1px inset rim, and the console alone casts a lift shadow. Glows are reserved for the warm core. All shadows are blurred and directionless or fall straight down; the only one that tints is the warm-core glow.

### Shadow Vocabulary
- **Rim** (`box-shadow: inset 0 0 0 1px var(--line)`): the edge of every panel, tile, slot, tab group and track; line-strong for interactive controls, a 2px mauve rim for wishlisted tiles, a skin-tinted mix on skin cards.
- **Lift** (`box-shadow: 0 18px 36px -16px #08080de6, 0 6px 12px -6px #08080d99`): the console panel and other `panel` material.
- **Halo Glow** (`box-shadow: 0 10px 34px -8px #cba6f780, 0 6px 22px -8px #fab38766`): under warm-core fills at rest; **Halo Glow Lift** (`0 18px 48px -8px #cba6f7a6, 0 8px 28px -8px #fab3878c`) on hover.
- **Float** (`box-shadow: 0 30px 60px -20px #08080de6`): the toast and the preview video frame.
- **Focus Ring** (`box-shadow: 0 0 0 2px #11111b, 0 0 0 4px #cba6f7`): every focus-visible element, blooming in over 280ms.

### Named Rules
**The Glass Floats Rule.** Backdrop blur (22px, saturate 170%) is for the one thing that floats over content, the toast. Panels, tiles and slots are solid.

**The Grain On Light Rule.** Grain sits over everything that glows: the Halo (0.16), warm-core fills (0.14) and the whole page (0.05).

## Shapes

Squared. Panels, tiles, board slots, tab groups, segments, player chips, flags and progress tracks have no radius. Controls that stand alone (buttons, the search field, the clear and remove buttons, the stage close, play and sound buttons, the toast, the logo) have 3px. Edges are drawn as inset box-shadow rims rather than borders, so a rim never changes a box's size; table rules are the one place a 1px border is used. The rarity chip is a 9px square of the rarity colour, and player keys are 10px squares. Skin pictures are never cropped: contained, centred, and shown at most at 1.5x their native 512px.

## Components

### Buttons
Quiet, solid controls; the only loud one is the lamp.
- **Shape:** gently squared (3px).
- **Default:** surface fill, ink text, line-strong rim, 40px tall, 16px sides, Geist 600 14px; hover goes one step lighter.
- **Danger:** transparent, danger text, 40% danger rim.
- **Want (the lamp):** 54px tall, 26px sides, warm-core gradient with grain and halo glow, on-halo text. Hover slides the gradient across and lifts the glow; press scales to 0.972 over 90ms.
- **Labels roll:** on hover a button's label leaves upward and a copy arrives from below (420ms, ease-out-expo).
- **Icon buttons:** 32-48px squares, transparent or ground fill, ink-muted turning ink on hover; remove-slot turns danger. Icons are inline SVG strokes at 1.75 (20px) or 2 (16px).

### Chips
- **Rarity chip:** Geist Mono 11px uppercase in ink-muted after a 9px square of the rarity colour.
- **Flag:** Geist Mono 11px uppercase on a 12% on-halo tint with a 35% rim; the "owned" flag is spark teal.
- **Owner name:** a ground fill with a line-strong rim, Geist 600 14px.

### Cards / Containers
- **Corner Style:** none.
- **Background:** panels on ground; tiles on ground-sunken, surface on hover; slots on ground; empty slots at 55% ground.
- **Shadow Strategy:** rim always; lift on panels; halo glow only on hits.
- **Border:** none; rims only (see Elevation & Depth).
- **Internal Padding:** 22px for console sections, 18px for cards, 12px for tiles, 14px for slots.
- **Hover:** tiles rise 2px on a spring and the pointer's sheen (a 240px ink glow at 11%) follows the cursor; slot pictures scale 1.04 and tilt -1.5deg; hits lean 3px toward the pointer.

### Inputs / Fields
- **Style:** a 58px search field on ground-deep with a line-strong rim, 3px corners, Geist 500 18px, peach caret, and a keyboard-hint key in mono.
- **Focus:** the rim turns mauve with a 3px 20% mauve halo; the field's icon and text brighten to ink.

### Navigation
- **Tabs:** a full-width rimmed strip, items divided by 1px rims, Geist 600 13px in ink-muted (12px on phones). The current tab is inverted (ink fill, ground-deep text). Hover is one surface pill that glides between items in 180ms; segments and player chips share the pill.

- **Pager:** where a list turns pages, a rimmed strip in the section's header: previous (chevron), the page count in Geist Mono, and a next button that names what the next page starts with (a friend, a skin line), in Geist 600 13px. The wheel over the list and PageUp/PageDown turn pages too. Hidden when everything fits.

- **Tabs:** each tab is an icon over its label (Geist 600, 13px; 12px on phones); when any label would not fit, all tabs show only their icons and keep the label as the name and tooltip. A section slides in from the console's side when its tab is chosen (a soft wipe, 560ms on the out-expo curve; a fade with reduced motion).
- **Finder:** search opens over the page as a rimmed panel on a dark scrim (full screen on a phone): the field, the n/25 count and a close button on top, the results below, turning pages in one-screen mode and scrolling in the phone sheet. The console's search is a full-width button that opens it; "/" and an empty slot's "+" open it too. Esc clears what was typed, then closes it.

### Countdown (signature)
The reset as a grand countdown, a timer people watch: hours, minutes and seconds in three squared cells (ground-deep, 1px rim), Bricolage digits at fixed width so nothing shifts, a mono label under each (beside it on short screens). A digit that changes rolls in from above (420ms, out-expo; none with reduced motion or in light mode), and the seconds tick live. Under the cells, the day as 24 squares, the board's own module: one lit per hour left, the hour in progress draining by the minute. The strip burns at its edge, where the lit time ends: the draining hour sheds square chips of itself (a share of a cell, so they read from phone to ultrawide) up and back over the spent hours, and a warm light *under* the grid shows only through the gaps and just above and below, so it never muddies lit against unlit; once a minute a shine runs down the lit hours. Beside the label, **Flick**: a reaction game on the strip itself. The squares go dark, one lights in spark teal after a random wait, and you click it (or press Space); five flicks make a round, scored by their average, with your best of the day and the crew's beside it (src/flick.ts, kept in memory, rolling over with the shop). A click before it lights is "too early". In the last minute the seconds turn peach, the last square beats once a second and the chips fly twice as fast; at zero the reset ritual takes over. Transform and opacity only; still in light mode and with reduced motion. Screen readers hear one sentence a minute instead of the ticking digits.

### How It Works (settings)
The bot's own guide under the settings rows: its sections as Bricolage titles over Geist reading text, with commands in mono mauve and the reset time in the reader's own zone. Two balanced columns, three on a panel 1100px or wider with reading-size type (18/30); as tall as its text, paging when the room runs out.

### Match Stats (the form box)
The crew's matches as a box you can turn (web/stats-chart.js), not a line chart. Up is ACS, across is K/D (log, 1.0 in the middle), depth is time, newest nearest. Each player is a strand following their form (a running average), each match a square bead on it (filled a win, outlined a loss, split a draw), each night of play a dated squared gate the strands pass through; matches played together share a depth and are joined by a hairline. The fourth dimension is the turn: **Now** (head-on) shows who ends nearest and highest, in form; **Over time** (side-on, near orthographic so heights stay honest) is ACS match by match with the nights as columns; drag to turn, it snaps to the nearer view. A few drifters run along each strand, past to present. Beside it a rail ranks the crew by form (a big form number, last five minus the five before, the last five results). Hover or focus a bead and a mauve slice runs through that match with everyone's line in it; arrow keys step through matches and players, a live region reads them. Players keep their colours; mauve only for focus and the picked match. Still (no loop) with reduced motion and in light mode; stops off-screen and in hidden tabs. Under it the table stays as the data view, and **Most played** and **By map** are runs: a square per match, oldest first, filled for a win and outlined for a loss (the countdown strip's module, the chart's beads), so length is how much it's played, fill the win rate and the end the recent form; then games, win rate (spark teal at or above even) and average ACS in fixed columns.

### Agent Card (signature)
The #1 agent as a squared card built from valorant-api's layers: the agent's gradient, its word art at 32% opacity, the full portrait standing on the bottom edge, a squared mastery plate (Riot's agent mastery from Patch 13.06, read with the shop from the undocumented `bloomline` endpoint: this Act's level big, the lifetime level under it; the match count when the levels aren't known), stepping up at Riot's portrait-accent levels 4, 7 and 10 in the agent's foil colours: a coloured rim, a foil rim with corner ticks, then a full foil frame with a crest and the number in the foil colour, kept through overlevel, and the name in Bricolage uppercase over a dark fade. It leans toward the pointer (up to 12deg), its layers sliding at different depths. Its coating is its own: an original motif drawn for that agent from who they are (Omen's shadow shards, Killjoy's circuit traces, Viper's hex cells, Sage's ice facets; ten parameterised families, a table of every agent, a role fallback for new ones, seeded by the UUID), a tiling SVG used as a mask over the agent's colours lifted toward white. At rest a faint print behind the figure; held, it lights in a pool at the pointer while the colour runs through it with the tilt, with a faint laminate band and a rim catching the light. The name art behind stays Riot's and untouched; reduced motion and light mode keep the card flat and the coating at rest. Clicking it opens the show-off stage: the agent on a turning rig over a grid floor with rising sparks, its numbers floating beside it. Beside the card: the numbers as Bricolage figures in rimmed cells (wins and K/D at or above even turn teal), the best map and the last results as small win/loss squares, then the roster of owned agents as square portraits that turns pages, each carrying its level in the corner and the same accent frame for its tier (no match counts beside Riot's levels, so a corner number is always a level).

### Board Slot (signature)
A square cell of the 25-slot bento: mono slot number top left, the picture centred and contained, the name below. A hit burns in the skin-tinted warm core at 2x2; a watched name is set as large type (Bricolage clamp 28-56px) with up to three matching pictures in a strip. Empty slots show a large muted numeral and a plus that turns mauve and rotates 90deg on hover; clicking one starts a search. Adding a skin flies its picture from the result into its slot and draws the heart.

### Stage (signature)
A full-screen view of one skin. The room dims to ground-deep and is lit by three radial lights in the skin's colours; the picture carries a deep drop shadow and a glow in its first colour; a contour aura (distance-field rings from the silhouette, every fifth line stronger, in the skin's colours, fading outward) reveals outward from the gun over 0.9s. The preview video, 16:9 in a rimmed frame, fades in over a shimmering placeholder once it plays; skins without a video get a centred showcase picture instead.

### Halo Colour Wave (signature)
Hovering a card for 120ms sends a wave of that skin's three colours across the Halo from the card's centre: a soft-edged circle revealing the new light over the old in about 0.7s (ease-out cubic). Opening a stage sends a stronger wave from the gun. Silver or white skins light the room in neutral silver, never with the previous skin's colours.

## Do's and Don'ts

### Do:
- **Do** give every skin card its own `--s1..--s3` colours and flip its text to ink when the fill is dark.
- **Do** keep panels, tiles and board slots at 0 radius and stand-alone controls at 3px.
- **Do** draw edges as 1px inset rims (line at rest, line-strong for controls) instead of borders.
- **Do** set the numbers people check (count, countdown, fractions) in Bricolage 800 and their captions in Geist Mono.
- **Do** separate material with the 6px gap and space the page with the pad (clamp 14-32px).
- **Do** move things on springs (smooth 0.5s with no bounce, snappy 0.5s with 0.15 bounce) and cascade lists 24ms apart, at most eight steps.
- **Do** give every motion a reduced-motion version (fades, no travel, no drift) and a light-mode version for when frames drop.
- **Do** select by inversion: ink fill with ground-deep text for the current tab, segment or player.
- **Do** keep every section inside one screen from a laptop up; a long list turns pages, and its next button says what comes next.

### Don't:
- **Don't** use the warm-core fill (gradient, grain, glow) for anything but today's hits (wherever a hit tile appears) and the wishlist button.
- **Don't** add a page scroll or a scrolling panel to a laptop or desktop layout; page it instead.
- **Don't** put backdrop blur on panels, tiles or slots; glass is for what floats.
- **Don't** use mauve as decoration; it means the visitor's own choice or focus.
- **Don't** round the board or the cards, and don't give buttons rounded pill ends.
- **Don't** crop or upscale skin pictures past 1.5x; contain them.
- **Don't** add neon, scanlines or angular "gamer" chrome, or float frosted cards over a blob gradient.
- **Don't** use hard offset shadows; coloured glows come only from the warm core, the skin's own colours, or the mauve focus rim.
