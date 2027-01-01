import { defineConfig, globalIgnores } from "eslint/config"
import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"

const STYLE_HOST =
  ":matches(JSXAttribute[name.name='className'], CallExpression[callee.name=/^(cn|cva)$/])"
const CLASS_HOST =
  ":matches(JSXAttribute[name.name=/^(className|.*ClassName)$/], CallExpression[callee.name=/^(cn|cva)$/])"

const RAW_COLOR_RE =
  "/(^|\\s|\\S:)(bg|text|border|ring|fill|stroke|divide|outline|accent)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]|(^|\\s|\\S:)(bg|text|border|ring|fill|stroke|divide|outline|accent)-(white|black)(\\/|\\s|$)/"

// Neutral fills come from state tokens only (docs/COLOR.md "Interaction
// states"): no opacity on a neutral fill, no arbitrary colour, and no raw
// surface swapped in on a state (hover:bg-muted). Status, primary and chart
// fills are out of scope.
const NEUTRAL_FILL_RE =
  "/(^|\\s|\\S:)(bg|fill)-(foreground|background|muted|subtle|input|accent|card|popover|floating-bar|secondary|secondary-hover|sidebar|sidebar-accent|sidebar-action-hover|sidebar-foreground|sidebar-muted|sidebar-accent-foreground|sidebar-border|sidebar-primary|sidebar-primary-foreground|sidebar-ring|border|control|control-hover|control-on|control-set|control-set-hover|control-readonly|control-disabled|chip|pill|label|label-hover|track|segment-track|segment-pill|table-head|table-hover|overlay-band|press|hover|selected|state-hover|state-selected|primary|primary-hover|primary-edge|primary-knob|accent-mark|tooltip|tooltip-fg|backdrop|wash|scrollbar|scrollbar-hover|placeholder|handle|handle-active|search-match|search-match-active|code-selection)\\/[0-9[(]|(^|\\s|\\S:)(bg|fill)-\\[(color-mix|oklch|oklab|rgb|hsl|#)|(^|\\s|\\S:)fill-(muted|subtle|card|popover|background|secondary)(\\s|$)|(^|[\\s:])(hover|focus|focus-visible|focus-within|active|disabled|read-only|open|aria-(expanded|selected|pressed|current|checked|disabled)|data-(highlighted|selected|checked|active|open|popup-open|disabled|pressed|readonly)|data-\\[(state|selected|highlighted|active|open|popup-open|checked)[^\\]]*\\]|has-\\[\\[aria-expanded=true\\]\\]|group-hover(\\/[a-z-]+)?)(:[^\\s]*)?:bg-(muted|subtle|card|popover|background|secondary|sidebar|input|wash)(\\s|$)/"

/* A filled accent control's border or ring in the fill colour: it drifts
   from the fill on hover (the fill moves, the line does not) and leaves a
   seam on rounded edges. Filled controls use border-transparent; a line that
   carries state on its own uses -primary-edge (docs/COLOR.md). */
const ACCENT_OUTLINE_RE =
  "/(^|\\s|\\S:)(border|inset-ring|ring|outline)-primary(\\/(?:[0-9]+|\\[[^\\]]+\\]|\\([^)]+\\)))?(\\s|$)/"

/* Status colours come as tokens (fill, text, wash, edge, line, ring:
   docs/COLOR.md "Statuses"), never as an opacity of one, and danger is
   spelled danger: the old `destructive` utilities took nine opacities. */
const STATUS_ALPHA_RE =
  "/(^|\\s|\\S:)(bg|text|border|ring|outline|fill|stroke|decoration|inset-ring)-(ok|warn|info|danger|destructive|chart-ok|chart-warn|chart-info|chart-danger)(-fg|-label|-icon|-bg|-bg-hover|-edge|-button-edge|-line|-ring)?\\/[0-9[(]|(^|\\s|\\S:)(bg|text|border|ring|outline|fill|stroke|inset-ring)-destructive(\\s|$)/"

/* Text has two greys and outlines have one token per job (docs/COLOR.md
   "Outlines"): a share of the text colour picked in a component is how the
   kit ended up with fourteen outline strengths. */
const LINE_ALPHA_RE =
  "/(^|\\s|\\S:)(text|border|ring|inset-ring|outline|divide|stroke|decoration)-(ring|foreground|muted-foreground|accent-foreground|card-foreground|popover-foreground|secondary-foreground|primary-foreground|primary|primary-hover|primary-edge|primary-knob|accent-mark|tooltip|tooltip-fg|pill|label|label-fg|placeholder|background|border|input|card|popover|muted|subtle|secondary|accent|control|chip|track|table-hover|overlay-band|table-head|control-set|control-disabled|switch-track|switch-track-hover|action-line|box-line|box-line-hover|swatch-line|popup-line|tooltip-edge|sidebar-float-edge|danger-button-edge|danger-line|danger-edge|danger-ring|ok-edge|warn-edge|info-edge|card-edge|control-set-line|pill-line|warn-pill-line|info-pill-line|danger-pill-line|surface-line|shell-line|halo|kbd-line|kbd-line-inverse|sidebar|sidebar-accent|sidebar-foreground|sidebar-muted|sidebar-accent-foreground|sidebar-border|sidebar-primary|sidebar-primary-foreground|sidebar-ring)\\/[0-9[(]/"

const UNDERLINE_RE = "/(^|\\s|\\S:)(hover:)?underline(\\s|$)/"
const ARBITRARY_TYPO_RE =
  "/(^|\\s|:)(?:text-\\[[^\\]]+\\]|leading-\\[(?!inherit\\])[^\\]]+\\]|tracking-\\[[^\\]]+\\]|\\[word-spacing:[^\\]]+\\])/"
const UPPERCASE_RE = "/(^|\\s|:)uppercase(\\s|$)/"
const TRACKING_WIDE_RE = "/(^|\\s|:)tracking-(wide|wider|widest)(\\s|$)/"
const OFF_SCALE_WEIGHT_RE =
  "/(^|\\s|:)font-(thin|extralight|light|bold|extrabold|black)(\\s|$)/"
const IMPORTANT_TYPO_RE =
  "/(^|\\s|:)(?:!(?:text-(?!clip(?:\\s|$))|font-|leading-|tracking-)[^\\s]+|(?:text-(?!clip!(?:\\s|$))|font-|leading-|tracking-)[^\\s]+!(?=\\s|$))/"
const TEXT_DESTRUCTIVE_RE = "/(^|\\s|\\S:)text-destructive(\\/|\\s|$)/"
const SOLID_STATUS_TEXT_RE = "/(^|\\s|\\S:)text-(ok|warn|info|danger)(\\s|$)/"
const RESTING_DANGER_RING_RE = "/(^|\\s)ring-danger-ring(\\s|$)/"
const HOVER_MOTION_RE =
  "/(^|\\s|:)(group-|peer-)?hover(\\/[a-z]+)?:-?(rotate|scale|translate|animate)-/"
const ACTIVE_PRESSED_RE = "/(^|\\s|\\S:)active:\\S/"
const DRAG_HANDLE_ACTIVE_RE =
  "/(^|\\s|\\S:)active:(?!\\s|$|(?:cursor-grabbing|ring-4|ring-halo|ring-danger-ring|after:bg-handle-active)(\\s|$))/"
const CSS_IN_JS_ACTIVE_RE = "/:active(\\b|$)/"
const COLOR_VAR_RE = "/var\\(--color-[a-z0-9-]+\\)/"
const HAS_SHADOW_POPUP_RE = "/(^|\\s|\\S:)shadow-popup(\\s|$)/"
const HAS_POPUP_EDGE_RE =
  "/(^|\\s)(?:group-data-\\[[^\\]]+\\]:)?(ring|border)-(popup-line|tooltip-edge|sidebar-float-edge|danger-button-edge)(\\s|$)/"
const SHADOW_POPUP_MISSING_EDGE_RE =
  "/^(?=.*(^|\\s|\\S:)shadow-popup(\\s|$))(?!.*(^|\\s)(?:group-data-\\[[^\\]]+\\]:)?(ring|border)-(popup-line|tooltip-edge|sidebar-float-edge|danger-button-edge)(\\s|$))/"
const OUTLINE_OFF_RE = "/(^|\\s)outline-(none|hidden)(\\s|$)/"
const FOCUS_OUTLINE_RE = "/(^|[\\s:])focus-visible:outline-[0-9]/"
const FOCUS_OUTLINE_SOLID_RE = "/(^|[\\s:])focus-visible:outline-solid(\\s|$)/"
const DEAD_FOCUS_OUTLINE_RE =
  "/^(?=.*(^|\\s)outline-(none|hidden)(\\s|$))(?=.*(^|[\\s:])focus-visible:outline-[0-9])(?!.*(^|[\\s:])focus-visible:outline-solid(\\s|$))/"
const DEAD_FOCUS_OUTLINE_MESSAGE =
  "This focus outline is never drawn: outline-none sets its style to none, and focus-visible:outline-2 only its width. Add focus-visible:outline-solid (docs/COLOR.md \"Outlines\")."
const HAS_ROW_HOST_RE = "/(^|\\s)row-host(\\s|$)/"
const HAS_SURFACE_RE =
  "/(^|\\s)(surface|bg-card|bg-popover|bg-muted|bg-subtle|bg-secondary|bg-control-readonly|bg-overlay-band|bg-table-hover|bg-label|bg-(ok|warn|info|danger)-bg)(\\s|$)/"
const ROW_HOST_ON_SURFACE_RE =
  "/(^|\\s)row-host\\b.*\\b(surface|bg-card|bg-popover|bg-muted|bg-subtle|bg-secondary|bg-control-readonly|bg-overlay-band|bg-table-hover|bg-label|bg-(ok|warn|info|danger)-bg)(\\s|$)|(^|\\s)(surface|bg-card|bg-popover|bg-muted|bg-subtle|bg-secondary|bg-control-readonly|bg-overlay-band|bg-table-hover|bg-label|bg-(ok|warn|info|danger)-bg)\\b.*\\brow-host(\\s|$)/"

const SHARED_STYLE_AND_CONTROL_RULES = [
  {
    selector: `:matches(Literal[value=${UNDERLINE_RE}], TemplateElement[value.raw=${UNDERLINE_RE}])`,
    message:
      "No underlined text: links are LinkButtons or Buttons (docs/DESIGN_GUIDELINES.md §3).",
  },
  {
    selector: `:matches(Literal[value=${ARBITRARY_TYPO_RE}], TemplateElement[value.raw=${ARBITRARY_TYPO_RE}])`,
    message:
      "No arbitrary typography bracket values (text-[...], leading-[...], tracking-[...]): use the canonical type scale or Tailwind v4 CSS-variable syntax (text-(length:--*), leading-(--*)) (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: `${CLASS_HOST} :matches(Literal[value=${UPPERCASE_RE}], TemplateElement[value.raw=${UPPERCASE_RE}])`,
    message:
      "No uppercase styling: Ashy uses sentence case everywhere (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: `:matches(Literal[value=${TRACKING_WIDE_RE}], TemplateElement[value.raw=${TRACKING_WIDE_RE}])`,
    message:
      "No wide letter-spacing (tracking-wide, tracking-wider, tracking-widest): use normal or tight tracking only (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: `:matches(Literal[value=${OFF_SCALE_WEIGHT_RE}], TemplateElement[value.raw=${OFF_SCALE_WEIGHT_RE}])`,
    message:
      "No off-scale font weights (font-thin/extralight/light/bold/extrabold/black): use font-normal (400), font-medium (500), or heading font-semibold (600) (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: `:matches(Literal[value=${IMPORTANT_TYPO_RE}], TemplateElement[value.raw=${IMPORTANT_TYPO_RE}])`,
    message:
      "No !important typography overrides (!text-*, !font-*, !leading-*, !tracking-* or trailing-bang equivalents): fix the underlying primitive or use its variant prop (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: `:matches(Literal[value=${RAW_COLOR_RE}], TemplateElement[value.raw=${RAW_COLOR_RE}])`,
    message:
      "Semantic tokens only: never use raw Tailwind palette colors or white/black utilities; use theme/status tokens (docs/DESIGN_GUIDELINES.md §4).",
  },
  {
    selector: `:matches(Literal[value=${STATUS_ALPHA_RE}], TemplateElement[value.raw=${STATUS_ALPHA_RE}])`,
    message:
      "Status colours are tokens, never an opacity: bg-danger-bg (wash), border-danger-edge (soft border), border-danger-line (invalid field), ring-danger-ring (destructive button in focus), bg-danger-bg-hover; and danger is spelled danger, not destructive (docs/COLOR.md).",
  },
  {
    selector: `:matches(Literal[value=${LINE_ALPHA_RE}], TemplateElement[value.raw=${LINE_ALPHA_RE}])`,
    message:
      "No opacity on a text, border, or ring-* outline colour. Text: text-foreground or text-muted-foreground (text-placeholder for what is not text). Outlines: border-border (separators), border-input (controls), border-action-line, border-box-line (unticked boxes), ring-swatch-line (swatches), border-popup-line (what floats), ring-halo (focus) (docs/COLOR.md \"Outlines\").",
  },
  {
    selector: `:matches(Literal[value=${ACCENT_OUTLINE_RE}], TemplateElement[value.raw=${ACCENT_OUTLINE_RE}])`,
    message:
      "No border or ring in the accent fill colour (border-primary, ring-primary, inset-ring-primary): it shows as a second outline when the fill changes on hover. A filled control uses border-transparent; a line that carries state alone uses border-primary-edge (docs/COLOR.md).",
  },
  {
    // Any string, not only className / cn() / cva(): class lists kept in
    // constants and maps slipped past the narrower check (docs/COLOR.md).
    selector: `:matches(Literal[value=${NEUTRAL_FILL_RE}], TemplateElement[value.raw=${NEUTRAL_FILL_RE}])`,
    message:
      "Neutral fills are state tokens only: bg-hover / bg-selected, bg-control(-hover/-on), bg-control-set(-hover), bg-chip, bg-pill, bg-label(-hover), bg-table-hover, bg-press, bg-accent (menu highlight), bg-sidebar-accent, bg-subtle, bg-overlay-band, bg-control-disabled / -readonly, and the fixed tokens in app/kit.css. No opacity, arbitrary colour or raw surface on a state (docs/COLOR.md).",
  },
  {
    // A Button's state fills live in its variant: a className hover / open
    // fill sits on another variant chain, does not replace the variant's own
    // and loses on CSS order (the bulk chip went darker on hover that way).
    selector:
      "JSXOpeningElement[name.name='Button'] JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s)((not-[a-z-]+|data-\\[[^\\]]+\\]):)*(hover|group-hover(\\/[a-z-]+)?|aria-expanded|data-popup-open|aria-pressed):([a-z-]+:)*bg-/], TemplateElement[value.raw=/(^|\\s)((not-[a-z-]+|data-\\[[^\\]]+\\]):)*(hover|group-hover(\\/[a-z-]+)?|aria-expanded|data-popup-open|aria-pressed):([a-z-]+:)*bg-/])",
    message:
      "Don't override a Button's hover / open fill in className: pick or add a Button variant (docs/COLOR.md, Interaction states). e2e/hover-direction.spec.ts checks the direction.",
  },
  {
    selector: `:matches(Literal[value=${TEXT_DESTRUCTIVE_RE}], TemplateElement[value.raw=${TEXT_DESTRUCTIVE_RE}])`,
    message:
      "Use text-danger-fg (AA >= 4.5:1 on washes and 12–14px error prose), text-danger-label (bare KPI/delta figures), or text-danger-icon (icons beside plain text) instead of text-destructive (docs/COLOR.md).",
  },
  {
    selector: `:matches(Literal[value=${SOLID_STATUS_TEXT_RE}], TemplateElement[value.raw=${SOLID_STATUS_TEXT_RE}])`,
    message:
      "Bare status solids (text-ok/warn/info/danger) only clear ~3:1. Use text-*-fg for washes and 12–14px error/status prose (AA >= 4.5:1), text-*-label for bare KPI/delta figures, or text-*-icon for icons beside text (docs/COLOR.md).",
  },
  {
    selector: `:matches(Literal[value=${RESTING_DANGER_RING_RE}], TemplateElement[value.raw=${RESTING_DANGER_RING_RE}])`,
    message:
      "ring-danger-ring is the focus ring of a destructive button: apply it only on focus (focus-visible: or focus-within:). An invalid field wears border-danger-line, and app/kit.css adds its ring in focus (docs/COLOR.md).",
  },
  {
    selector:
      "ImportSpecifier[imported.name=/^(MoreHorizontal|MoreVertical|Ellipsis|EllipsisVertical)(Icon)?$/]",
    message:
      "A menu's three dots are MoreIcon (components/ui/more-icon.tsx): the icon set's get lost beside 14px text.",
  },
  {
    selector: `:matches(Literal[value=${HOVER_MOTION_RE}], TemplateElement[value.raw=${HOVER_MOTION_RE}])`,
    message:
      "Nothing turns, grows or slides because the pointer is on it: hover changes colour only (docs/DESIGN_GUIDELINES.md, Motion Budget).",
  },
  {
    selector: `:matches(Literal[value=${ACTIVE_PRESSED_RE}], TemplateElement[value.raw=${ACTIVE_PRESSED_RE}])`,
    message:
      "Ashy has no momentary :active press state on buttons or controls (docs/COLOR.md, Interaction states). Documented drag-handle exceptions: components/ui/slider.tsx and components/ui/drawer.tsx.",
  },
  {
    selector: `Property > Literal.key[value=${CSS_IN_JS_ACTIVE_RE}]`,
    message:
      "Ashy has no momentary :active press state in CSS-in-JS themes either (docs/COLOR.md, Interaction states).",
  },
  {
    selector: `:matches(Literal[value=${COLOR_VAR_RE}], TemplateElement[value.raw=${COLOR_VAR_RE}])`,
    message:
      "Never reference Tailwind's :root-resolved var(--color-*) in TS/TSX (R22): use the surface-aware semantic token (e.g. var(--track), var(--popover)) so it adapts to cards and overlays.",
  },
  {
    selector: "JSXOpeningElement[name.name=/^(select|datalist)$/]",
    message:
      "No native <select>/<datalist> (OS menu): use SelectField, SearchSelect or MultiSelect from components/kit (docs/DESIGN_GUIDELINES.md §5).",
  },
  {
    selector:
      "JSXAttribute[name.name='type'][value.value=/^(date|time|datetime-local|month|week|color)$/]",
    message:
      "No OS picker inputs: use DateField or DateTimeField from components/kit (docs/DESIGN_GUIDELINES.md §5).",
  },
  {
    selector: "JSXAttribute[name.name='type'][value.value='range']",
    message:
      "No raw range input: use Slider from components/ui/slider (docs/DESIGN_GUIDELINES.md §5).",
  },
  {
    selector: "JSXAttribute[name.name='asChild']",
    message:
      "Base UI has no asChild prop: compose with render={<Link ... />} (plus nativeButton={false} on Button) (docs/BUILDING_WITH_ASHY.md §2).",
  },
  {
    selector: `CallExpression[callee.name=/^(cn|cva)$/]:has(:matches(Literal[value=${HAS_SHADOW_POPUP_RE}], TemplateElement[value.raw=${HAS_SHADOW_POPUP_RE}])):not(:has(:matches(Literal[value=${HAS_POPUP_EDGE_RE}], TemplateElement[value.raw=${HAS_POPUP_EDGE_RE}])))`,
    message:
      "Every shadow-popup floating surface must declare an explicit resting edge token (border-popup-line, border-tooltip-edge, border-sidebar-float-edge, or border-danger-button-edge) (docs/COLOR.md).",
  },
  {
    selector: `:matches(Literal[value=${SHADOW_POPUP_MISSING_EDGE_RE}], TemplateElement[value.raw=${SHADOW_POPUP_MISSING_EDGE_RE}]):not(CallExpression[callee.name=/^(cn|cva)$/] *)`,
    message:
      "Every shadow-popup floating surface must declare an explicit resting edge token (border-popup-line, border-tooltip-edge, border-sidebar-float-edge, or border-danger-button-edge) (docs/COLOR.md).",
  },
  {
    selector:
      "JSXOpeningElement[name.property.name='Popup'] JSXAttribute[name.name='className'] :matches(Literal[value=/^(?=.*(^|\\s|\\S:)shadow-popup(\\s|$))(?!.*(^|\\s)outline-(none|hidden)(\\s|$))/], TemplateElement[value.raw=/^(?=.*(^|\\s|\\S:)shadow-popup(\\s|$))(?!.*(^|\\s)outline-(none|hidden)(\\s|$))/])",
    message:
      "Base UI Popup elements with shadow-popup must declare outline-hidden (or outline-none) so global outline-ring never paints over the popup edge.",
  },
  {
    selector: `CallExpression[callee.name=/^(cn|cva)$/]:has(:matches(Literal[value=${OUTLINE_OFF_RE}], TemplateElement[value.raw=${OUTLINE_OFF_RE}])):has(:matches(Literal[value=${FOCUS_OUTLINE_RE}], TemplateElement[value.raw=${FOCUS_OUTLINE_RE}])):not(:has(:matches(Literal[value=${FOCUS_OUTLINE_SOLID_RE}], TemplateElement[value.raw=${FOCUS_OUTLINE_SOLID_RE}])))`,
    message: DEAD_FOCUS_OUTLINE_MESSAGE,
  },
  {
    selector: `:matches(Literal[value=${DEAD_FOCUS_OUTLINE_RE}], TemplateElement[value.raw=${DEAD_FOCUS_OUTLINE_RE}]):not(CallExpression[callee.name=/^(cn|cva)$/] *)`,
    message: DEAD_FOCUS_OUTLINE_MESSAGE,
  },
  {
    selector: `:matches(Literal[value=${ROW_HOST_ON_SURFACE_RE}], TemplateElement[value.raw=${ROW_HOST_ON_SURFACE_RE}])`,
    message:
      "Do not combine row-host with .surface, .bg-card, .bg-popover, or FILL_SURFACES (bg-muted, bg-subtle, bg-label, bg-*-bg, ...): place row-host on an inner row child so --surface and row hover propagate cleanly (docs/COLOR.md).",
  },
  {
    selector: `CallExpression[callee.name=/^(cn|cva)$/]:has(:matches(Literal[value=${HAS_ROW_HOST_RE}], TemplateElement[value.raw=${HAS_ROW_HOST_RE}])):has(:matches(Literal[value=${HAS_SURFACE_RE}], TemplateElement[value.raw=${HAS_SURFACE_RE}]))`,
    message:
      "Do not combine row-host with .surface, .bg-card, .bg-popover, or FILL_SURFACES (bg-muted, bg-subtle, bg-label, bg-*-bg, ...): place row-host on an inner row child so --surface and row hover propagate cleanly (docs/COLOR.md).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='CopyButton'] JSXAttribute[name.name='label'] :matches(Literal[value=/^copy\\s/i], TemplateElement[value.raw=/^copy\\s/i])",
    message:
      'CopyButton already prepends "Copy " to label for its aria-label and tooltip: pass the noun only (e.g. label="password", not label="Copy password").',
  },
]

const LINK_AND_CLICK_RULES = [
  {
    selector:
      "JSXElement[openingElement.name.name=/^(Link|IntentLink)$/]:not(JSXAttribute[name.name='render'] JSXElement)",
    message:
      "No clickable text: use RowLink (a whole row), LinkButton or a Button with render={<Link ... />} (docs/DESIGN_GUIDELINES.md §3).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='a']:not(JSXAttribute[name.name='render'] JSXOpeningElement) > JSXAttribute[name.name='href']",
    message:
      "No clickable text: an <a href> needs to be a Button (render={<a ... />}) or a LinkButton (docs/DESIGN_GUIDELINES.md §3).",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(span|div|td|p|li)$/] > JSXAttribute[name.name=/^onClick(Capture)?$/]",
    message:
      "No clickable text: put the action on a Button, not a span/div/td/p/li (docs/DESIGN_GUIDELINES.md §3).",
  },
  {
    selector: "JSXAttribute[name.name='type'][value.value='search']",
    message:
      'Use SearchInput from components/kit/search-input instead of a raw type="search" input (docs/DESIGN_GUIDELINES.md §5).',
  },
]

// Screens compose the kit; they do not re-tune it (docs/KIT_MAP.md, "Layers").
const SCREEN_FILES = ["app/**/*.tsx", "components/examples/**/*.tsx"]
const SCREEN_IGNORES = ["app/(docs)/**", "app/layout.tsx"]

const ARBITRARY_PX_RE =
  "/(^|\\s|:)-?(?!(?:text|leading|tracking)-)[a-z][a-z-]*-\\[-?[0-9.]+px\\]/"
const SCREEN_SEMIBOLD_RE = "/(^|\\s|:)font-semibold(\\s|$)/"
const PRIMITIVE_TYPO_OVERRIDE_RE =
  "/(^|\\s|:)!?(?:text-(?:xs|sm|base|lg|[2-9]?xl|\\[|\\()(?:\\/[^\\s!]+)?|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|sans|serif|mono|heading|\\[|\\()|leading-[^\\s!]+|tracking-[^\\s!]+)(?=\\s|$|!)/"
const ARBITRARY_SIZE_UNIT_RE =
  "/(^|\\s|:)-?((min-|max-)?[wh]|gap(-[xy])?|[pm][xytrblse]?)-\\[-?[0-9.]+(rem|em|%|ch|[dsl]?v[hw])\\]/"
const ARBITRARY_SPACING_MATH_RE =
  "/(^|\\s|:)-?(gap(-[xy])?|[pm][xytrblse]?)-\\[(calc|min|max|clamp)\\(/"
const FRACTIONAL_SPACING_RE =
  "/(^|\\s|:)-?(gap(-[xy])?|[pm][xytrblse]?)-[0-9]+\\.(?!5(?:\\s|$|!))[0-9]+(\\s|$|!)/"
const IMPORTANT_LAYOUT_RE =
  "/(^|\\s|:)(!-?(gap(-[xy])?|p[xytrblse]?|m[xytrblse]?|(min-|max-)?[hw]|items|justify|self)-[^\\s]+|-?(gap(-[xy])?|p[xytrblse]?|m[xytrblse]?|(min-|max-)?[hw]|items|justify|self)-[^\\s]+!(\\s|$))/"
const PADDING_OVERRIDE_RE =
  "/(^|\\s|:)!?p([xytrblse])?-(?:[0-9]|px\\b|\\[|\\()/"
const LEGACY_TABLE_CELL_HIDE_RE =
  "/(^|\\s)(sm|md|lg|xl|2xl):table-cell(\\s|$)/"

const SCREEN_RULES = [
  {
    selector:
      "Property[key.name='onSelect'] > ArrowFunctionExpression > UnaryExpression[operator='void']",
    message:
      "Return the promise, `onSelect: () => mute(id)`: the menu shows the row as busy until it settles. `void` throws it away and the row looks untouched (RowMenu, docs/DESIGN_GUIDELINES.md §7).",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(Button|ActionButton|LinkButton)$/] > JSXAttribute[name.name='size'] Literal[value=/^(xs|sm|lg|icon-sm|icon-lg)$/], JSXOpeningElement[name.name='CopyButton']:has(> JSXAttribute[name.name='text']) > JSXAttribute[name.name='size']",
    message:
      "One button size: leave `size` out (32px), or size=\"icon\". Smaller ones belong to tables, fields and code blocks, and the kit draws those; size=\"icon-xs\" is for an icon beside a value in its line (docs/DESIGN_GUIDELINES.md §4).",
  },
  {
    // Forms in an overlay are out: they open once the page is live. So is a form action, which React handles.
    selector:
      "JSXOpeningElement[name.name='form']:not(:has(> JSXAttribute[name.name=/^(method|action)$/])):not(JSXElement[openingElement.name.name=/^(Dialog|AlertDialog|Sheet|Drawer|Popover)Content$/] JSXOpeningElement)",
    message:
      'Give a page\'s <form> method="dialog": before the page is live, Enter would send it as a plain GET, which reloads the page, loses the text and puts it in the address (docs/DESIGN_GUIDELINES.md §5).',
  },
  {
    // Any string literal/template (matching NEUTRAL_FILL_RE) so module-level constants cannot bypass lint.
    selector: `:matches(Literal[value=${ARBITRARY_PX_RE}], TemplateElement[value.raw=${ARBITRARY_PX_RE}])`,
    message:
      "No hand-tuned pixel sizes in screens (w-[113px]): use the spacing scale, a kit prop, or fix the kit component that needs the nudge (docs/KIT_MAP.md).",
  },
  {
    selector: `:matches(Literal[value=${ARBITRARY_SIZE_UNIT_RE}], TemplateElement[value.raw=${ARBITRARY_SIZE_UNIT_RE}])`,
    message:
      "No hand-tuned arbitrary rem/em/%/ch/vh/vw sizes (w-[...], min-h-[...], max-w-[...], gap-[...], p-[...], m-[...]) in screens: use the spacing scale, a kit prop, or a semantic CSS variable (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `:matches(Literal[value=${ARBITRARY_SPACING_MATH_RE}], TemplateElement[value.raw=${ARBITRARY_SPACING_MATH_RE}])`,
    message:
      "No CSS math functions (calc/min/max/clamp) on padding, margin, or gap utilities in screens: use the spacing scale or fix the kit component (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `:matches(Literal[value=${FRACTIONAL_SPACING_RE}], TemplateElement[value.raw=${FRACTIONAL_SPACING_RE}])`,
    message:
      "No non-.5 fractional spacing utilities (e.g. p-3.25, px-4.75) in screens: stick to the 4px spacing grid and standard .5 steps (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `:matches(Literal[value=${IMPORTANT_LAYOUT_RE}], TemplateElement[value.raw=${IMPORTANT_LAYOUT_RE}])`,
    message:
      "No !important layout, spacing, or alignment overrides (!gap-*, gap-*!, !p-*, !m-*, !h-*, !w-*, items-*!, justify-*!, self-*!) in screens: fix the kit component or pass its prop instead (docs/KIT_MAP.md).",
  },
  {
    selector: `:matches(Literal[value=${SCREEN_SEMIBOLD_RE}], TemplateElement[value.raw=${SCREEN_SEMIBOLD_RE}])`,
    message:
      "No ad-hoc font-semibold in screens: heading primitives (PageHeader, Section) own weight 600; use font-medium (500) or font-normal (400) in screen content (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: "JSXOpeningElement[name.name=/^h[1-6]$/]",
    message:
      "No raw <h1>-<h6> headings in screens: use PageHeader, Section, CardTitle, or overlay title primitives (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: `JSXOpeningElement[name.name=/^(CardTitle|CardDescription|DialogTitle|AlertDialogTitle|SheetTitle|DrawerTitle|Section|ItemDescription)$/] > JSXAttribute[name.name='className'] :matches(Literal[value=${PRIMITIVE_TYPO_OVERRIDE_RE}], TemplateElement[value.raw=${PRIMITIVE_TYPO_OVERRIDE_RE}])`,
    message:
      "No typography overrides (text-xs/sm/base/lg/xl, font-*, leading-*, tracking-*) on CardTitle, CardDescription, DialogTitle, AlertDialogTitle, SheetTitle, DrawerTitle, Section, or ItemDescription in screens: use semantic color tokens or the primitive's built-in scale (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector: `JSXOpeningElement[name.name=/^(Card|CardHeader|CardContent|CardFooter|AccordionTrigger|AccordionContent|Item|TabsContent|DialogHeader|DialogFooter|PopoverContent|Section|Facts)$/] > JSXAttribute[name.name='className'] :matches(Literal[value=${PADDING_OVERRIDE_RE}], TemplateElement[value.raw=${PADDING_OVERRIDE_RE}])`,
    message:
      "No padding override utilities (p-*, px-*, py-*, pt-*, pb-*, pl-*, pr-*, ps-*, pe-*) on kit/UI primitives in screens: use built-in variants/props (Item variant=\"row\", Section inset, Card size) or fix the primitive (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `JSXOpeningElement[name.name='DefinitionList'] > JSXAttribute[name.name='className'] :matches(Literal[value=${PADDING_OVERRIDE_RE}]:not([value=/^(surface p-\\(--surface-pad\\)|p-\\(--surface-pad\\) surface)$/]), TemplateElement[value.raw=${PADDING_OVERRIDE_RE}])`,
    message:
      "No padding override utilities on DefinitionList in screens: wrap it in Card/CardContent or use standalone \"surface p-(--surface-pad)\" (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXAttribute[name.name='style'] Property:matches([key.name=/^padding(Top|Right|Bottom|Left|Inline|InlineStart|InlineEnd|Block|BlockStart|BlockEnd)?$/], [key.value=/^padding(Top|Right|Bottom|Left|Inline|InlineStart|InlineEnd|Block|BlockStart|BlockEnd)?$/])",
    message:
      "No inline style={{ padding* }} in screens: use the spacing scale and kit primitives (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='ScrollArea'] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/], TemplateElement[value.raw=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/])",
    message:
      "No fixed-height scroll areas in screens: a card is as tall as its content, and a sticky MainAside caps it at the page area and scrolls it inside (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(Card|ChartCard|FormCard|MainAside)$/] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/], TemplateElement[value.raw=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/])",
    message:
      "No fixed heights (h-* / max-h-*) on Card, ChartCard, FormCard, or MainAside in screens: cards size to their content (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='Card'] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)overflow-hidden(\\s|$)/], TemplateElement[value.raw=/(^|\\s|:)overflow-hidden(\\s|$)/])",
    message:
      "Use overflow-clip instead of overflow-hidden on Card so rings clip without creating an accidental scroll container (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name=/^(DialogFooter|SheetFooter)$/] JSXText[value=/^\\s*Close\\s*$/]",
    message:
      "One way out: a dialog without an action has the cross and no footer; a footer holds Cancel and the action (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `${STYLE_HOST} :matches(Literal[value=/(^|\\s)surface(\\s|$).*overflow-hidden|overflow-hidden.*(^|\\s)surface(\\s|$)/], TemplateElement[value.raw=/(^|\\s)surface(\\s|$).*overflow-hidden|overflow-hidden.*(^|\\s)surface(\\s|$)/])`,
    message:
      "Use overflow-clip instead of overflow-hidden on .surface panels (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='DialogContent'] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/], TemplateElement[value.raw=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/])",
    message:
      "No fixed heights (h-* / max-h-*) on DialogContent in screens: compose 3-zone DialogHeader + DialogBody + DialogFooter so tall content scrolls cleanly inside the viewport (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='DialogContent'] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)overflow-hidden(\\s|$)/], TemplateElement[value.raw=/(^|\\s|:)overflow-hidden(\\s|$)/])",
    message:
      "No overflow-hidden on DialogContent in screens: use DialogBody for 3-zone viewport scrolling (or overflow-clip for custom shells) (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(DialogBody|AlertDialogBody)$/] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)overflow-hidden(\\s|$)/], TemplateElement[value.raw=/(^|\\s|:)overflow-hidden(\\s|$)/])",
    message:
      "No overflow-hidden override on DialogBody/AlertDialogBody in screens: pass <DialogBody scrollable={false}> when a child surface owns scrolling (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `JSXOpeningElement[name.name=/^(DialogBody|AlertDialogBody)$/] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)(!?p([xytrblse])?-(?:[0-9]|px\\b|\\[|\\()|-?mt-\\S+)/], TemplateElement[value.raw=/(^|\\s|:)(!?p([xytrblse])?-(?:[0-9]|px\\b|\\[|\\()|-?mt-\\S+)/])`,
    message:
      "No padding (p-*, px-*, py-*, pt-*, pb-*, pl-*, pr-*, ps-*, pe-*) or mt-* overrides on DialogBody/AlertDialogBody in screens: wrap all three zones in <form className=\"contents\"> so DialogBody keeps its standard px-(--overlay-px) py-4 padding and scroll-fade clearance (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(DialogBody|AlertDialogBody)$/] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/], TemplateElement[value.raw=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/])",
    message:
      "No fixed heights (h-* / max-h-*) on DialogBody/AlertDialogBody in screens: 3-zone DialogBody sizes automatically inside DialogContent's viewport cap (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name='CardStack'] > JSXElement[openingElement.name.name='Section']",
    message:
      "Keep <Section> outside <CardStack>: CardStack groups cards at --card-gap while top-level Sections sit at the page's gap-6 rhythm (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name='Definition'] JSXOpeningElement[name.name='Meter']:has(JSXAttribute[name.name='variant'][value.value='inline']):not(:has(JSXAttribute[name.name='hideLabel']))",
    message:
      "Pass hideLabel on inline <Meter variant=\"inline\" hideLabel /> inside <Definition> so the label is not duplicated and the bar keeps its min-w-24 track (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name=/^(PageHeader|CardHeader|FilterBar)$/] JSXOpeningElement[name.name='TabsList']",
    message:
      "Never place TabsList inside PageHeader, CardHeader, or FilterBar: tabs open the content they switch at an 8px gap (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: "JSXOpeningElement[name.name=/^(table|thead|tbody|tr|td|th)$/]",
    message:
      "No raw <table> in screens: use ListTable or DataTable from components/kit (docs/DESIGN_GUIDELINES.md §6).",
  },
  {
    selector:
      ":matches(CallExpression[callee.object.name='window'][callee.property.name=/^(confirm|alert|prompt)$/], CallExpression[callee.name=/^(confirm|alert|prompt)$/])",
    message:
      "Use ConfirmDialog or toast instead of browser confirm/alert/prompt dialogs (docs/DESIGN_GUIDELINES.md §7).",
  },
  {
    selector:
      "CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]",
    message:
      "Never call .toLocaleString() in screens (causes SSR/client hydration mismatches): use Time or lib/format.ts (docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name='Field']:has(JSXOpeningElement[name.name='Field'] > JSXAttribute[name.name='orientation'][value.value='horizontal']):has(> JSXElement[openingElement.name.name='Switch']) > JSXElement[openingElement.name.name='div']",
    message:
      'Use <FieldContent> (not a raw <div>) beside <Switch> inside <Field orientation="horizontal"> so its hint stands under its label (components/ui/field.tsx).',
  },
  {
    selector:
      "JSXElement[openingElement.name.name='Field'] > JSXElement[openingElement.name.name=/^(FieldContent|FieldLabel)$/] ~ JSXElement[openingElement.name.name='Switch']",
    message:
      "Put <Switch> before its label (<FieldContent> or <FieldLabel>), as a checkbox: at the far end nobody sees which label it belongs to (docs/DESIGN_GUIDELINES.md).",
  },
  {
    // A search box or filter bar rendered as its own block next to a table
    // becomes a separate page section (PageFrame's section gap) instead of
    // sitting in the table's strip, and loses the phone filter drawer and the
    // NoMatches reset.
    selector:
      ":matches(JSXElement, JSXFragment):has(> JSXElement[openingElement.name.name=/^(DataTable|ListTable|CardList|Filtered)$/]) > JSXElement:not([openingElement.name.name=/^(DataTable|ListTable|CardList|Filtered)$/]) JSXOpeningElement[name.name=/^(SearchInput|FilterBar|QueryFilters)$/]",
    message:
      "Pass search and filters to the table, not as a block beside it: <DataTable filters={filterBar}>, <ListTable filters={filterBar}>, <CardList filters={filterBar}> or <Filtered by={filterBar}>. As a sibling it gets a page-section gap instead of the table strip's (docs/BUILDING_WITH_ASHY.md).",
  },
  {
    selector:
      "JSXElement:has(> JSXElement[openingElement.name.name='Input']) > JSXElement[openingElement.name.name='Button'] JSXAttribute[name.name='size'][value.value=/^(sm|xs|icon-sm|icon-xs)$/]",
    message:
      'Match button height to sibling <Input> by leaving size out (never "sm"/"xs"): it grows with the field on touch by itself (.agents/skills/ashy/SKILL.md §3).',
  },
  {
    selector:
      "JSXElement:has(> JSXOpeningElement[name.name='FilterField']) > JSXElement > JSXOpeningElement JSXAttribute[name.name='placeholder']",
    message:
      "Omit placeholder on controls inside <FilterField>: FilterField already supplies the pill label (.agents/skills/ashy/SKILL.md §3).",
  },
  {
    selector:
      "JSXElement:has(> JSXOpeningElement[name.name='FilterField']:has(JSXAttribute[name.name='onClear'])) > JSXElement > JSXOpeningElement[name.name='SelectField']",
    message:
      "A filter takes several values: use <MultiSelect> (checkboxes) inside <FilterField onClear>. A <SelectField> is only for what always has one value (a chart's metric), and that has no onClear (docs/DESIGN_GUIDELINES.md §7 Filters).",
  },
  {
    selector: "JSXOpeningElement[name.name='pre']",
    message:
      "No raw <pre> in screens: use CodeBlock from components/ui/code-block (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `:matches(Literal[value=${LEGACY_TABLE_CELL_HIDE_RE}], TemplateElement[value.raw=${LEGACY_TABLE_CELL_HIDE_RE}])`,
    message:
      "No legacy viewport table-cell hiding (hidden sm:table-cell / md:table-cell / lg:table-cell): use column meta.priority (1..4) so TableCore budgets columns cleanly (docs/DESIGN_GUIDELINES.md §6).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name=/^(CardGrid|Section)$/] > JSXElement[openingElement.name.name='FadeScroll']",
    message:
      "Do not place <FadeScroll> directly inside CardGrid or Section: FadeScroll belongs inside a fixed frame (CardContent, DialogBody, PopoverContent, DrawerBody) (docs/DESIGN_GUIDELINES.md §6).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='FadeScroll']:not(JSXElement[openingElement.name.name=/^(CardContent|DialogBody|AlertDialogBody|PopoverContent|DrawerBody|SheetBody)$/] *) > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/], TemplateElement[value.raw=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/])",
    message:
      "No fixed-height FadeScroll (h-* / max-h-*) outside a fixed frame (CardContent, DialogBody, PopoverContent, DrawerBody): paginate long page lists or wrap FadeScroll inside a bounded container (docs/DESIGN_GUIDELINES.md §6).",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(DataTable|ListTable)$/] > JSXAttribute[name.name='pageSize'] > JSXExpressionContainer > :matches(Literal[raw=/^[0-9]+(\\.[0-9]+)?$/]:not([value=10]):not([value=20]):not([value=50]):not([value=100]):not([value=200]), UnaryExpression[operator='-'])",
    message:
      "Use a canonical pageSize from DEFAULT_PAGE_SIZE_OPTIONS (10, 20, 50, 100, 200; default DEFAULT_PAGE_SIZE = 20) on DataTable/ListTable (docs/DESIGN_GUIDELINES.md §6).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='CappedList'] > JSXAttribute[name.name='cap'] > JSXExpressionContainer > Literal[value>20]",
    message:
      "CappedList cap must stay <= 20 (recommended 5–10): use DataTable or ListTable for larger collections (docs/DESIGN_GUIDELINES.md §6).",
  },
  {
    selector:
      "CallExpression[callee.name=/^(useCloseGuard|useLeaveGuard)$/] LogicalExpression[operator='&&']:has(UnaryExpression[operator='!'][argument.name=/^(saving|busy|isSaving|submitting|pending)$/])",
    message:
      "Keep leave/close guards armed while saving (pass dirty, not dirty && !saving) so navigation or dismissal mid-save is blocked (docs/DESIGN_GUIDELINES.md §7).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name='DialogContent'] JSXOpeningElement > JSXAttribute[name.name='autoFocus']",
    message:
      "Do not set autoFocus inside DialogContent: let Base UI Dialog manage initial focus cleanly so animations and return-focus work reliably.",
  },
  {
    selector:
      "JSXElement[openingElement.name.name='Card'] JSXOpeningElement > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s)surface(\\s|$)/], TemplateElement[value.raw=/(^|\\s)surface(\\s|$)/])",
    message:
      "Do not nest a .surface panel inside <Card>: use CappedList or Item variant=\"row\" directly inside CardContent (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='StatusBadge'] > JSXAttribute[name.name='look'] > JSXExpressionContainer > ObjectExpression",
    message:
      "Declare StatusBadge looks via defineStatuses() + statusOf() instead of inline look={{ ... }} objects (.agents/skills/ashy/SKILL.md §1).",
  },
  {
    selector:
      "JSXElement:has(> JSXOpeningElement > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s)border(\\s|$)/], TemplateElement[value.raw=/(^|\\s)border(\\s|$)/])):has(> JSXElement[openingElement.name.name='Field'] > JSXElement[openingElement.name.name='Switch'])",
    message:
      "Do not place <Switch> inside a bordered frame: render unframed <Field orientation=\"horizontal\"> rows (.agents/skills/ashy/SKILL.md §3).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name='DialogContent'] JSXOpeningElement > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s)(sm|md|lg|xl|2xl):grid-cols-/], TemplateElement[value.raw=/(^|\\s)(sm|md|lg|xl|2xl):grid-cols-/])",
    message:
      "Do not use viewport grid-cols-* (sm:/md:/lg:grid-cols-*) inside DialogContent: use container queries (@[26rem]:grid-cols-*) so dialog columns respond to modal width (.agents/skills/ashy/SKILL.md §1).",
  },
  {
    selector:
      "JSXElement[openingElement.name.name='StatusBadge'][children.length>0]:not(:has(JSXOpeningElement[name.name='StatusBadge'] > JSXAttribute[name.name='title']))",
    message:
      "When overriding StatusBadge children (e.g. a version/count), pass title so the underlying state label remains accessible to screen readers (components/kit/status-badge.tsx).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='CardAction'] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s)self-center(\\s|$)/], TemplateElement[value.raw=/(^|\\s)self-center(\\s|$)/])",
    message:
      "Do not override CardAction with self-center: CardAction stays line-1 aligned (self-start with -my-1 overhang; docs/DESIGN_GUIDELINES.md §1).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='PopoverContent'] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s)grid(\\s|$)/], TemplateElement[value.raw=/(^|\\s)grid(\\s|$)/])",
    message:
      "Do not override PopoverContent display with grid: PopoverContent relies on flex flex-col for --available-height scroll containment (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement > JSXAttribute[name.name='className'] :matches(Literal[value=/(?=.*(^|\\s)bg-control(\\s|$))(?=.*(^|\\s)border-border(\\s|$))/], TemplateElement[value.raw=/(?=.*(^|\\s)bg-control(\\s|$))(?=.*(^|\\s)border-border(\\s|$))/])",
    message:
      "Do not pair interactive bg-control with static separator border-border: use border-input or border-action-line, or an Ashy Button variant (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement:has(JSXAttribute[name.name='role'][value.value=/^(meter|progressbar)$/]):not(:has(JSXAttribute[name.name='data-slot'][value.value='progress-track']))",
    message:
      "Custom role=\"meter\" or role=\"progressbar\" tracks in screens must carry data-slot=\"progress-track\" so Windows forced-colors keeps the track outline (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector:
      "JSXOpeningElement > JSXAttribute[name.name='className'] :matches(Literal[value=/(?=.*(^|\\s)focus-visible:border-ring(\\s|$))(?=.*(^|\\s)focus-visible:ring-halo(\\s|$))(?!.*(^|\\s)border(\\s|$))/], TemplateElement[value.raw=/(?=.*(^|\\s)focus-visible:border-ring(\\s|$))(?=.*(^|\\s)focus-visible:ring-halo(\\s|$))(?!.*(^|\\s)border(\\s|$))/])",
    message:
      "Do not combine focus-visible:border-ring + focus-visible:ring-halo on a borderless element (Light mode falls back to a 16% halo with no visible border): use focus-visible:ring-2 focus-visible:ring-ring instead (app/kit.css).",
  },
]

const SCREEN_IMPORT_RULES = {
  patterns: [
    {
      group: ["@base-ui/react", "@base-ui/react/*"],
      message:
        "Screens use components/kit and components/ui, never Base UI directly (docs/KIT_MAP.md).",
    },
    {
      group: ["@/components/ui/table"],
      message:
        "Screens use ListTable or DataTable from components/kit, not the bare table primitive (docs/DESIGN_GUIDELINES.md §6).",
    },
    {
      group: ["@/components/ui/sheet"],
      message:
        "Screens use Dialog (components/ui/dialog) for previews and quick edits, never side sheets (Sheet is for the phone sidebar only; docs/DESIGN_GUIDELINES.md §2).",
    },
    {
      group: ["@/components/ui/context-menu"],
      message:
        "Screens never build their own right-click menu: table rows use RowMenu + rowMenuOpeners(...) or built-in Select Mode (docs/DESIGN_GUIDELINES.md §6).",
    },
    {
      group: ["@/components/kit/page-frame"],
      message:
        "AppShell already wraps routes in <PageFrame contained>: screens should return a React Fragment directly (no redundant grid wrapper) instead of nesting another PageFrame.",
    },
  ],
}

const DOCS_EXAMPLE_RULES = [
  {
    selector:
      "JSXOpeningElement[name.name='Example'] > JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)pb-0(\\s|$)/], TemplateElement[value.raw=/(^|\\s|:)pb-0(\\s|$)/])",
    message:
      "Do not pass pb-0 on <Example> (it collides with FormBar's negative bottom bleed): use default padding or <Example compact> instead (docs/DESIGN_GUIDELINES.md §2).",
  },
  {
    selector: `JSXOpeningElement[name.name='Example']:has(JSXAttribute[name.name='bleed']) > JSXAttribute[name.name='className'] :matches(Literal[value=${PADDING_OVERRIDE_RE}], TemplateElement[value.raw=${PADDING_OVERRIDE_RE}])`,
    message:
      "Do not combine bleed with p-* padding overrides on <Example>: use <Example compact> for compact framed examples (docs/DESIGN_GUIDELINES.md §2).",
  },
]

const LINK_AND_UI_FILES = [
  "components/kit/entity-chip.tsx",
  "components/kit/link-button.tsx",
  "components/kit/row-link.tsx",
  "components/ui/**/*.tsx",
]

const BG_SIDEBAR_SURFACE_RULE = {
  selector:
    "JSXOpeningElement:has(JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|\\S:)bg-sidebar(\\s|$)/], TemplateElement[value.raw=/(^|\\s|\\S:)bg-sidebar(\\s|$)/])):not(:has(JSXAttribute[name.name='data-sidebar-surface']))",
  message:
    'Any element using bg-sidebar outside <Sidebar> must set data-sidebar-surface="" so Light mode night sidebar tokens apply (docs/THEMES.md).',
}

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Design rules as code (docs/DESIGN_GUIDELINES.md §3, §4, §5).
  {
    files: ["**/*.tsx"],
    ignores: LINK_AND_UI_FILES,
    rules: {
      "no-restricted-syntax": [
        "error",
        ...LINK_AND_CLICK_RULES,
        ...SHARED_STYLE_AND_CONTROL_RULES,
        BG_SIDEBAR_SURFACE_RULE,
      ],
    },
  },
  // Pure TypeScript modules in app/components/lib/hooks also obey token & state-fill rules.
  {
    files: ["app/**/*.ts", "components/**/*.ts", "lib/**/*.ts", "hooks/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...SHARED_STYLE_AND_CONTROL_RULES],
    },
  },
  // Docs pages: keep shared style/link rules plus targeted <Example> padding guards.
  {
    files: ["app/(docs)/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...LINK_AND_CLICK_RULES,
        ...SHARED_STYLE_AND_CONTROL_RULES,
        BG_SIDEBAR_SURFACE_RULE,
        ...DOCS_EXAMPLE_RULES,
      ],
    },
  },
  // Screens: the same rules, plus the ones that keep them on the kit.
  {
    files: SCREEN_FILES,
    ignores: SCREEN_IGNORES,
    rules: {
      "no-restricted-syntax": [
        "error",
        ...LINK_AND_CLICK_RULES,
        ...SHARED_STYLE_AND_CONTROL_RULES,
        BG_SIDEBAR_SURFACE_RULE,
        ...SCREEN_RULES,
      ],
      "no-restricted-imports": ["error", SCREEN_IMPORT_RULES],
    },
  },
  // Standalone ContextMenu primitive showcase is the only example allowed to import ui/context-menu.
  {
    files: ["components/examples/context-menu.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: SCREEN_IMPORT_RULES.patterns.filter(
            (p) => !p.group.includes("@/components/ui/context-menu")
          ),
        },
      ],
    },
  },
  // Layers point one way: ui never reaches up into kit, kit and lib never into screens.
  {
    files: ["components/ui/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/components/kit/*",
                "@/components/widgets/*",
                "@/app/*",
                "@/components/examples/*",
              ],
              message:
                "components/ui is the bottom layer: it cannot import the kit, widgets, or screens (docs/KIT_MAP.md).",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["components/kit/**", "hooks/**", "lib/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/components/widgets/*",
                "@/app/*",
                "@/components/examples/*",
                "@/components/docs/*",
              ],
              message:
                "The kit never imports widgets, screens, examples or docs (docs/KIT_MAP.md).",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["components/widgets/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/app/*",
                "@/components/examples/*",
                "@/components/docs/*",
                "@/components/studio/*",
              ],
              message:
                "Widgets never import screens, examples, docs or studio (docs/KIT_MAP.md).",
            },
          ],
        },
      ],
    },
  },
  // Link wrappers and stock UI primitives may wrap bare <a>/<Link>, but still
  // obey no-underline, semantic-color, text-danger-fg, bg-sidebar, and native-control rules.
  {
    files: LINK_AND_UI_FILES,
    ignores: ["components/ui/sidebar.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...SHARED_STYLE_AND_CONTROL_RULES,
        BG_SIDEBAR_SURFACE_RULE,
      ],
    },
  },
  // Sidebar itself is the source of bg-sidebar surfaces.
  {
    files: ["components/ui/sidebar.tsx"],
    rules: {
      "no-restricted-syntax": ["error", ...SHARED_STYLE_AND_CONTROL_RULES],
    },
  },
  // Documented drag-handle :active exceptions (slider thumb grabbing cursor/halo &
  // drawer drag handle) only allow the exact drag-handle active classes.
  {
    files: ["components/ui/slider.tsx", "components/ui/drawer.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...SHARED_STYLE_AND_CONTROL_RULES.map((rule) =>
          rule.selector.includes("active:")
            ? {
                selector: `:matches(Literal[value=${DRAG_HANDLE_ACTIVE_RE}], TemplateElement[value.raw=${DRAG_HANDLE_ACTIVE_RE}])`,
                message: rule.message,
              }
            : rule
        ),
        BG_SIDEBAR_SURFACE_RULE,
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    ".next/**",
    ".next-*/**",
    "test-results/**",
    "playwright-report/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
])

export default eslintConfig
