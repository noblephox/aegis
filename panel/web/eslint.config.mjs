import { defineConfig, globalIgnores } from "eslint/config"
import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"

const STYLE_HOST =
  ":matches(JSXAttribute[name.name='className'], CallExpression[callee.name=/^(cn|cva)$/])"

const RAW_COLOR_RE =
  "/(^|\\s|\\S:)(bg|text|border|ring|fill|stroke|divide|outline|accent)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]|(^|\\s|\\S:)(bg|text|border|ring|fill|stroke|divide|outline|accent)-(white|black)(\\/|\\s|$)/"

// Neutral fills come from state tokens only (docs/COLOR.md "Interaction
// states"): no opacity on a neutral fill, no arbitrary colour, and no raw
// surface swapped in on a state (hover:bg-muted). Status, primary and chart
// fills are out of scope.
const NEUTRAL_FILL_RE =
  "/(^|\\s|\\S:)(bg|fill)-(foreground|background|muted|input|accent|card|popover|secondary|sidebar|sidebar-accent|border)\\/[0-9[]|(^|\\s|\\S:)(bg|fill)-\\[(color-mix|oklch|oklab|rgb|hsl|#)|(^|\\s|\\S:)fill-(muted|card|popover|background|secondary)(\\s|$)|(^|[\\s:])(hover|focus|focus-visible|focus-within|active|disabled|read-only|open|aria-(expanded|selected|pressed|current|checked|disabled)|data-(highlighted|selected|checked|active|open|popup-open|disabled|pressed|readonly)|data-\\[(state|selected|highlighted|active)[^\\]]*\\]|has-\\[\\[aria-expanded=true\\]\\]|group-hover(\\/[a-z-]+)?)(:[^\\s]*)?:bg-(muted|card|popover|background|secondary|sidebar|input|wash)(\\s|$)/"

/* A filled accent control's border or ring in the fill colour: it drifts
   from the fill on hover (the fill moves, the line does not) and leaves a
   seam on rounded edges. Filled controls use border-transparent; a line that
   carries state on its own uses -primary-edge (docs/COLOR.md). */
const ACCENT_OUTLINE_RE =
  "/(^|\\s|\\S:)(border|inset-ring|ring|outline)-primary(\\/[0-9]+)?(\\s|$)/"

/* Status colours come as tokens (fill, text, wash, edge, line, ring:
   docs/COLOR.md "Statuses"), never as an opacity of one, and danger is
   spelled danger: the old `destructive` utilities took nine opacities. */
const STATUS_ALPHA_RE =
  "/(^|\\s|\\S:)(bg|text|border|ring|outline|fill|stroke|decoration|inset-ring)-(ok|warn|info|danger|destructive)(-fg|-label|-icon|-bg|-edge|-line|-ring)?\\/[0-9[]|(^|\\s|\\S:)(bg|text|border|ring|outline|fill|stroke|inset-ring)-destructive(\\s|$)/"

/* Text has two greys and outlines have one token per job (docs/COLOR.md
   "Outlines"): a share of the text colour picked in a component is how the
   kit ended up with fourteen outline strengths. */
const LINE_ALPHA_RE =
  "/(^|\\s|\\S:)(text|border|ring|inset-ring|outline|divide|stroke|decoration)-(ring|foreground|muted-foreground|accent-foreground|label-fg|placeholder|background|border|input|card|sidebar-foreground|sidebar-border)\\/[0-9[]/"

const UNDERLINE_RE = "/(^|\\s|\\S:)(hover:)?underline(\\s|$)/"
const TEXT_DESTRUCTIVE_RE = "/(^|\\s|\\S:)text-destructive(\\/|\\s|$)/"

const SHARED_STYLE_AND_CONTROL_RULES = [
  {
    selector: `${STYLE_HOST} :matches(Literal[value=${UNDERLINE_RE}], TemplateElement[value.raw=${UNDERLINE_RE}])`,
    message:
      "No underlined text: links are LinkButtons or Buttons (docs/DESIGN_GUIDELINES.md §3).",
  },
  {
    selector: `${STYLE_HOST} :matches(Literal[value=${RAW_COLOR_RE}], TemplateElement[value.raw=${RAW_COLOR_RE}])`,
    message:
      "Semantic tokens only: never use raw Tailwind palette colors or white/black utilities; use theme/status tokens (docs/DESIGN_GUIDELINES.md §4).",
  },
  {
    selector: `:matches(Literal[value=${STATUS_ALPHA_RE}], TemplateElement[value.raw=${STATUS_ALPHA_RE}])`,
    message:
      "Status colours are tokens, never an opacity: bg-danger-bg (wash), border-danger-edge (soft border), border-danger-line / ring-danger-ring (invalid field), bg-danger-bg-hover; and danger is spelled danger, not destructive (docs/COLOR.md).",
  },
  {
    selector: `:matches(Literal[value=${LINE_ALPHA_RE}], TemplateElement[value.raw=${LINE_ALPHA_RE}])`,
    message:
      "No opacity on a text or outline colour. Text: text-foreground or text-muted-foreground (text-placeholder for what is not text). Outlines: border-border (separators), border-input (controls), border-action-line, border-box-line (unticked boxes), ring-swatch-line (swatches), border-popup-line (what floats), ring-halo (focus) (docs/COLOR.md \"Outlines\").",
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
      "Neutral fills are state tokens only: bg-hover / bg-selected, bg-control(-hover), bg-control-set(-hover), bg-label(-hover), bg-table-*, bg-accent (menu highlight), bg-sidebar-accent, bg-control-disabled / -readonly, and the fixed tokens in app/kit.css. No opacity, arbitrary colour or raw surface on a state (docs/COLOR.md).",
  },
  {
    // A Button's state fills live in its variant: a className hover / open
    // fill sits on another variant chain, does not replace the variant's own
    // and loses on CSS order (the bulk chip went darker on hover that way).
    selector:
      "JSXOpeningElement[name.name='Button'] JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s)(not-[a-z-]+:)*(hover|aria-expanded|data-popup-open|aria-pressed):([a-z-]+:)*bg-/], TemplateElement[value.raw=/(^|\\s)(not-[a-z-]+:)*(hover|aria-expanded|data-popup-open|aria-pressed):([a-z-]+:)*bg-/])",
    message:
      "Don't override a Button's hover / open fill in className: pick or add a Button variant (docs/COLOR.md, Interaction states). e2e/hover-direction.spec.ts checks the direction.",
  },
  {
    selector: `${STYLE_HOST} :matches(Literal[value=${TEXT_DESTRUCTIVE_RE}], TemplateElement[value.raw=${TEXT_DESTRUCTIVE_RE}])`,
    message:
      "Use WCAG AA text-danger-fg instead of text-destructive for text/icons (docs/DESIGN_GUIDELINES.md §4).",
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

const ARBITRARY_PX_RE = "/(^|\\s|:)-?[a-z][a-z-]*-\\[-?[0-9.]+px\\]/"

const SCREEN_RULES = [
  {
    selector: `${STYLE_HOST} :matches(Literal[value=${ARBITRARY_PX_RE}], TemplateElement[value.raw=${ARBITRARY_PX_RE}])`,
    message:
      "No hand-tuned pixel sizes in screens (w-[113px]): use the spacing scale, a kit prop, or fix the kit component that needs the nudge (docs/KIT_MAP.md).",
  },
  {
    selector:
      "JSXOpeningElement[name.name='ScrollArea'] JSXAttribute[name.name='className'] :matches(Literal[value=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/], TemplateElement[value.raw=/(^|\\s|:)(max-)?h-(\\d|\\[|\\()/])",
    message:
      "No fixed-height scroll areas in screens: a card is as tall as its content, and a sticky MainAside caps it at the page area and scrolls it inside (docs/DESIGN_GUIDELINES.md §5).",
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
      group: ["@/components/kit/page-frame"],
      message:
        'AppShell already wraps routes in <PageFrame contained>: screens should return a <div className="grid gap-6"> (or fragment) instead of nesting another PageFrame.',
    },
  ],
}

const LINK_AND_UI_FILES = [
  "components/kit/entity-chip.tsx",
  "components/kit/link-button.tsx",
  "components/kit/row-link.tsx",
  "components/ui/**/*.tsx",
]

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
        ...SCREEN_RULES,
      ],
      "no-restricted-imports": ["error", SCREEN_IMPORT_RULES],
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
              group: ["@/components/kit/*", "@/app/*", "@/components/examples/*"],
              message:
                "components/ui is the bottom layer: it cannot import the kit or screens (docs/KIT_MAP.md).",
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
              group: ["@/app/*", "@/components/examples/*", "@/components/docs/*"],
              message:
                "The kit never imports screens, examples or docs (docs/KIT_MAP.md).",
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
  // obey no-underline, semantic-color, text-danger-fg, and native-control rules.
  {
    files: LINK_AND_UI_FILES,
    rules: {
      "no-restricted-syntax": ["error", ...SHARED_STYLE_AND_CONTROL_RULES],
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
