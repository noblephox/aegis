/**
 * THE ASHY PALETTE SPEC: the one place colour decisions are made.
 *
 * Everything in app/themes.css and lib/palette.generated.ts is generated from
 * this file by `npm run palette` and checked by `npm run palette:check`
 * against the rules in scripts/palette/rules.mjs. Read docs/COLOR.md before
 * changing anything here: it says which numbers are free to tune and which
 * are fixed.
 *
 * Three independent axes, plus the mode (Light, Dual, Dark):
 *   data-gray      the base: the hue and strength of the neutral tint
 *   data-theme     the accent: the hue of buttons, focus, ticks
 *   data-contrast  the level: contrast of texts and outlines, and the tint
 */

/* ── Levels (`data-contrast`) ────────────────────────────────────────────
   Crisp -> balanced -> soft: contrast falls and tint rises. A base is as
   strong in every mode. Accents are the same at every level. */
export const LEVELS = [
  {
    id: "crisp",
    label: "Crisp",
    description: "The most contrast and the least tint: sharp text, clear outlines.",
  },
  {
    id: "balanced",
    label: "Balanced",
    description: "Easy to look at, still sharp to read.",
  },
  {
    id: "soft",
    label: "Soft",
    description: "The least contrast and the most tint: gentle text, pale outlines.",
  },
]
export const DEFAULT_LEVEL = "balanced"

/* ── The engine's offsets ────────────────────────────────────────────────
   Everything below is the same for every hue (scripts/palette/engine.mjs).
   Never tune a number for one colour: R12 runs the rules on hues nobody
   picked. */

/** The share of the full tint at each level, in every mode. Crisp is close
 *  to neutral; the base shows from balanced on. */
export const TINT = [0.18, 0.53, 0.89]
/** The chroma of a full tint. */
export const FULL_TINT = 0.018
/** A base has one tint, the same in every mode: the full one, or less where
 *  its hue holds less than `full` chroma near white, at lightness `l`. */
export const HOLD = { l: 0.95, full: 0.0328 }

/* What a level sets, as [crisp, balanced, soft] contrast against the card.
   The same in every mode. `spread` moves the fills a little; contrast belongs
   to texts and outlines, because a fill that only gets darker looks dirty. */
export const CONTRAST = {
  text: [16.5, 13.5, 11],
  muted: [10.5, 8, 6.4],
  placeholder: [6, 4.6, 3.6],
  line: [1.65, 1.42, 1.26],
  control: [3, 2.1, 1.6],
  spread: [1.25, 1.08, 0.95],
}

/* Fills, as [contrast off the card, weight of the tint].
     row       a hovered table row: wide, so it stays lighter than the page
     hover     anything small you point at (menu item, button, side menu item)
     selected  pressed toggles, calendar ranges
     quiet     muted blocks; track  the tab track: not highlights
     page      by level. Light's is pale: what is lit on it goes past it. Dual's
               is the deepest, most tinted surface: white cards stand on it, and
               what is lit on it goes up toward white
     lifted    Dual: where something lit on the page lands (PAGE_LIT)
   `spread` moves all but the page.
   Highlights always take the base, never the accent, in every mode.
   `dark` steps upwards; only its page is below the card. */
export const FILLS = {
  light: {
    row: [1.06, 1.1],
    hover: [1.17, 1.7],
    selected: [1.24, 2],
    page: [[1.12, 1.12, 1.12], 0.85],
    quiet: [1.085, 1.25],
    track: [1.19, 1.5],
  },
  // Dual is Light with a coloured page.
  dual: { page: [[1.34, 1.31, 1.285], 2.44], lifted: [1.12, 0.85] },
  dark: {
    row: [1.09, 1.2],
    hover: [1.2, 1.5],
    selected: [1.29, 1.8],
    page: [[1.12, 1.12, 1.12], 1],
    quiet: [1.13, 1.35],
    track: [1.22, 1.6],
  },
}

/* How much tint the rest carries. Outlines take more than the page: a dark
   outline with no colour, beside a tint, is the muddy one. */
export const WEIGHT = {
  card: 1.15, // Dark's
  ink: 0.35,
  line: 1.6,
  off: 0.8,
  shadow: 2.5,
  chart: 1.2,
  heat: 2.4,
}

/* Contrast off the card that no level changes, or as a multiple of the
   level's control outline (`set`, a control holding a value). */
export const OUTLINE = {
  set: 1.25,
  box: 2.4, // an unticked box stays findable at every level
  boxHover: 1.35,
  empty: 1.3,
  off: 2,
  offHover: 2.5,
  popover: 1.1, // Dark's menus above their card
}

/** Dark's card lightness, by level. */
export const DARK_CARD = { crisp: 0.21, balanced: 0.225, soft: 0.252 }

/* Dual's sidebar: the base's night colour. Its lightness by level, the
   step up to a hovered or current item (one fill), and its tint, far above the
   page's: a night that is only grey looks dead. */
export const NIGHT = {
  l: { crisp: 0.2, balanced: 0.235, soft: 0.265 },
  item: 0.105,
  tint: [1.07, 1.5, 1.78],
}

/* The resting wash of a control (input, select, outlined button) in Dark,
   as a share of --wash; the states stack on it. Light's rest on the card. */
export const CONTROL_REST = 0.11

/* ── Fills on a surface ──────────────────────────────────────────────────
   One ink (--wash) and one share per role. A fill is always the surface it
   sits on with that share of ink laid over it, so it stands as far off the
   page, a popover or a red box as off a card. This table is the only place
   that says which role a token takes; themes.css and the rules both read it.
     ink    --wash, --line-ink or a status ink
     share  the custom property holding its strength
     over   "surface", another token, or null (see-through: it may lie on
            anything, a lit row or an open control included)
   See-through: what appears under the pointer, and every line, so a box's edge
   is laid on the box's own fill. Solid: what must not change as its row lights
   up (labels, badges), and whole rows (seams).
   A control: lit is one hover step on its own white (--control-ground; Dark's
   control is see-through, so nothing), pressed is pushed into the surface,
   disabled has no fill. Told apart everywhere (R23). */
export const ON_SURFACE = {
  "--state-hover": ["--wash", "--hover-a", null],
  "--state-selected": ["--press-ink", "--selected-a", null],
  "--control-hover": ["--press-ink", "--control-hover-a", "--control-ground"],
  "--control-on": ["--press-ink", "--control-selected-a", null],
  "--accent": ["--wash", "--hover-a", "--surface"],
  "--table-hover": ["--wash", "--row-a", "--surface"],
  "--press": ["--wash", "--again-a", "--table-hover"],
  "--muted": ["--wash", "--quiet-a", "--surface"],
  "--secondary": ["--wash", "--quiet-a", "--surface"],
  "--secondary-hover": ["--wash", "--again-a", "--secondary"],
  "--control-readonly": ["--wash", "--readonly-a", "--surface"],
  "--segment-track": ["--wash", "--still-a", "--surface"],
  "--segment-pill": ["--pill-ink", "--pill-a", "--segment-track"],
  "--label": ["--wash", "--still-a", "--surface"],
  "--label-hover": ["--wash", "--again-a", "--label"],
  // The empty part of a meter, a slider, a progress bar.
  "--track": ["--wash", "--track-a", "--surface"],
  "--skeleton": ["--wash", "--quiet-a", null],
  "--heat-empty": ["--wash", "--quiet-a", null],
  "--code-highlight": ["--wash", "--quiet-a", null],
  "--border": ["--line-ink", "--line-a", null],
  "--surface-line": ["--line-ink", "--line-a", "--card"],
  // A status in Light is laid on white wherever it stands: over a tinted page
  // red turns brown. Its own colour sets it off there. Dark's is laid in place.
  "--status-ground": ["--card", "--clean-a", "--surface"],
  "--ok-bg": ["--ok-ink", "--ok-a", "--status-ground"],
  "--warn-bg": ["--warn-ink", "--warn-a", "--status-ground"],
  "--info-bg": ["--info-ink", "--info-a", "--status-ground"],
  "--danger-bg": ["--danger-ink", "--danger-a", "--status-ground"],
  "--danger-bg-hover": ["--danger-ink", "--danger-hover-a", "--status-ground"],
}

/* What paints a surface. Everything directly inside one takes it as its
   --surface and lays every fill again from there (palette.mjs surfaceBlocks):
   whatever hands down an ink also lays the fills, so no nesting can keep fills
   finished for another place. A new opaque container gets a line here, nothing
   else.
     SURFACES       the fixed ones
     FILL_SURFACES  fills that hold things themselves: a quiet block, a status
                    box. What is in a status box is laid from its own colour:
                    grey on red is mud
     CONTROLS       a control changes colour under what is in it, so the surface
                    in it is see-through. `.on-control` marks a part laid over a
                    field as its sibling (a clear button): CSS cannot see that */
export const SURFACES = {
  "--background": [".bg-background", ".bg-shell-bar"],
  "--card": [".bg-card", ".surface", ".surface-divided > *"],
  "--popover": [".bg-popover", ".bg-floating-bar"],
}
export const CONTROLS = [":is(.bg-control, .bg-control-set) > *", ".on-control"]
/** In Light, what only sits on the page (labels, tab tracks)
 *  takes this much of its share there: the full one looks dirty beside the
 *  status badges. */
export const STILL_ON_PAGE = 0.65

/* Dual's page is darker than its highlights, so a fill on it goes the other way: up,
   with white for ink. As contrast off white (`hover` and `still` land on
   FILLS.dual.lifted). What is pressed still goes down, or it would look like
   a resting white control; `pressed` is off the page. */
export const PAGE_LIT = { quiet: 1.2, pressed: 1.1 }
export const FILL_SURFACES = {
  "--muted": [".bg-muted", ".bg-subtle"],
  "--control-readonly": [".bg-control-readonly", ".bg-overlay-band"],
  "--danger-bg": [".bg-danger-bg"],
  "--warn-bg": [".bg-warn-bg"],
  "--ok-bg": [".bg-ok-bg"],
  "--info-bg": [".bg-info-bg"],
}

/* ── Bases (`data-gray`) ─────────────────────────────────────────────────
   A base is a hue, or null for none. How much of it shows is the level's
   business (TINT). Two warm bases and five cool ones, spaced by how
   different their pages look, not by equal degrees. */
export const BASES = [
  {
    id: "graphite",
    label: "Graphite",
    description: "Pure grey, no tint. Goes with every accent.",
    hue: null,
  },
  {
    id: "clay",
    label: "Clay",
    description: "Warm terracotta grey.",
    hue: 56,
  },
  {
    id: "sand",
    label: "Sand",
    description: "Warm stone, a touch of gold.",
    hue: 82,
  },
  {
    id: "moss",
    label: "Moss",
    description: "Sage green-grey.",
    hue: 139,
  },
  {
    id: "mist",
    label: "Mist",
    description: "Teal-grey, like sea fog.",
    hue: 185,
  },
  {
    id: "steel",
    label: "Steel",
    description: "Clear blue-grey.",
    hue: 228,
  },
  {
    id: "dusk",
    label: "Dusk",
    description: "Indigo-violet night.",
    hue: 277,
  },
  {
    id: "heather",
    label: "Heather",
    description: "Mauve, a dusty violet-pink.",
    hue: 326,
  },
]
export const DEFAULT_BASE = "graphite"

/* ── Accents (`data-theme`) ──────────────────────────────────────────────
   Every accent is one number: a degree on the accent curve. The curve is
   Tailwind v4's 17 hand-tuned hues at one step (ACCENT_STEP, between its
   300 and 400), interpolated between neighbouring hues
   (scripts/palette/tailwind.mjs, build.mjs onCurve), so every degree keeps
   Tailwind's by-eye lightness and chroma for that hue. From the degree:
     fill     the curve at ACCENT_STEP, the same in Light and Dark
              (--primary, --accent-mark)
     hover    the curve ACCENT_HOVER_STEP darker in Light, lighter in Dark
              (half a Tailwind step: a full step jumped too far)
     text     near-white where it clears 4.5:1, else near-black
   Ring, line markers and tints are solved from the fill against our own
   surfaces (R7, R15). Ash is the base itself. Accents are the same at every
   contrast level and may sit on status hues (a decision). The thirteen sit 14-38 degrees apart
   around the circle. */
export const ACCENT_STEP = 370
export const ACCENT_HOVER_STEP = 50
export const ACCENTS = [
  {
    id: "ash",
    label: "Ash",
    description: "The base itself: its text colour as the button.",
    neutral: true,
  },
  { id: "flamingo", label: "Flamingo", description: "Hot pink.", hue: 0 },
  { id: "coral", label: "Coral", description: "Warm coral red.", hue: 20 },
  { id: "papaya", label: "Papaya", description: "Ripe orange-red.", hue: 34 },
  { id: "marigold", label: "Marigold", description: "Golden orange.", hue: 72 },
  { id: "citron", label: "Citron", description: "Lemon yellow.", hue: 108 },
  { id: "kiwi", label: "Kiwi", description: "Bright yellow-green.", hue: 122 },
  { id: "mint", label: "Mint", description: "Fresh green.", hue: 160 },
  { id: "lagoon", label: "Lagoon", description: "Blue-green.", hue: 180 },
  { id: "glacier", label: "Glacier", description: "Icy cyan.", hue: 200 },
  { id: "sky", label: "Sky", description: "Clear sky blue.", hue: 228 },
  { id: "cornflower", label: "Cornflower", description: "Soft blue.", hue: 252 },
  { id: "periwinkle", label: "Periwinkle", description: "Blue-violet.", hue: 274 },
  { id: "lavender", label: "Lavender", description: "Light violet.", hue: 290 },
]
export const DEFAULT_ACCENT = "ash"

export const ACCENT_MIN_CHROMA = 0.085

/* ── Bases x accents ─────────────────────────────────────────────────────
   Not every tint goes with every accent: a tinted surface and an accent
   whose hues sit at an awkward angle make each other look muddy. The
   pairing is computed from the angle between base and accent hues
   (build.mjs pairingOf), never set by hand:
     recommended  within PAIRING_ANGLES.recommended degrees: one family
     avoid        within PAIRING_ANGLES.avoid: a right-ish angle, muddy
     ok           otherwise (across the circle reads as deliberate contrast)
   Graphite and Ash go with everything. R14 checks every base has two
   recommended accents besides Ash and every accent is recommended on at
   least one tinted base. The switcher marks "avoid" with a dashed outline. */
export const PAIRING_ANGLES = { recommended: 55, avoid: [95, 130] }

/* ── The hue map ─────────────────────────────────────────────────────────
   Statuses own four fixed degrees (STATUS_HUES) and never move; accents
   sit anywhere on the curve (they may sit on a status hue, R8). Charts
   are neutral or a status (see Charts). */
export const STATUS_HUES = { danger: 25, warn: 62, ok: 154, info: 258 }

/* ── Statuses ────────────────────────────────────────────────────────────
   Generated per mode, identical for every base, level and accent:
     solid  the curve at STATUS_STEP (dots, icons, borders, --destructive);
            in Light stepped deeper until it clears 3:1 on every card, and
            Critical always 0.08 darker than Warning
     text   the curve's chroma at the lightness that reads STATUS_TEXT on
            the card (the worst card of every base and level)
     wash   Light: the line colour, Dark: the solid, laid over the card until
            it stands STATUS_WASH off it. Light's solid is too deep for a
            fill: it made the washes dull
     line   the curve at STATUS_LINE_STEP (a chart series that is a state)
   Dark sits a little brighter (text 9:1, the solid a step lighter, the wash
   stronger): coloured text and fills read dimmer on dark at the same
   ratio. The one place the modes are deliberately not mirrored. */
export const STATUS_STEP = { light: 550, dark: 350 }
export const STATUS_TEXT = { light: 5.6, dark: 9 }
/** The curve step a status text takes its chroma from. */
export const STATUS_TEXT_STEP = { light: 650, dark: 250 }
/* Status words and figures without a pill (--*-label). On a badge the text
   leans on its wash; alone it has to carry the colour, and Light's badge text
   looked brown and bottle green there. Light: as full as the hue goes at the
   least contrast small text may have, warning nearer red, where a deep orange
   stays orange. Dark: the badge text with more chroma. */
export const STATUS_LABEL = {
  light: { ratio: 4.5, chroma: 0.24, hues: { danger: 22, warn: 48, ok: 152, info: 256 } },
  dark: { ratio: 8.2, times: 1.3 },
}
/** A hovered red button: this many times its wash. */
export const DANGER_HOVER = 1.5
export const STATUS_WASH = { light: 1.18, dark: 1.26 }

/* ── Charts ──────────────────────────────────────────────────────────────
   A chart is neutral, or it shows a status. The accent never draws data: it
   means "press this", and a chart in the brand's colour says nothing.
     neutral  --chart-1..6: greys of the base, as contrast off the card,
              strongest first. --chart-value, one measure alone, is the first.
              The first four part clearly; past six, fold into "Other".
     status   --chart-ok/warn/info/danger: the status hues at
              STATUS_LINE_STEP, for a series or a part that is a state.
   Charts always pair a series with a legend, label or value, so a shade is
   never the only carrier. */
export const CHART_INK = {
  light: [7, 4, 2.6, 1.95, 1.55, 1.3],
  dark: [9, 5, 3.2, 2.2, 1.7, 1.4],
}
export const STATUS_LINE_STEP = { light: 480, dark: 400 }
/* A heat ramp (calendars, density grids): four more greys of the base,
   quietest first, with the page's text on top (4.5:1, R10). */
export const HEAT_INK = { light: [1.16, 1.34, 1.58, 1.9], dark: [1.25, 1.5, 1.8, 2.15] }
