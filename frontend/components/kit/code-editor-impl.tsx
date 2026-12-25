"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import CodeMirror, { ExternalChange } from "@uiw/react-codemirror"
import { autocompletion, type CompletionSource } from "@codemirror/autocomplete"
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { Compartment, type Extension } from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  tooltips,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view"
import { tags as t } from "@lezer/highlight"

import { useInSidebarSurface } from "@/components/ui/sidebar-surface"
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect"
import { useIsMobile } from "@/hooks/use-mobile"

/**
 * CodeEditor's body: CodeMirror 6, coloured from the panel's tokens (so it
 * follows light and dark). Never import it directly: CodeEditor loads it
 * through next/dynamic with one language (code-editor-python.tsx,
 * code-editor-json.tsx), so CodeMirror stays out of the shared bundle and an
 * editor downloads only its own grammar.
 */

export type CodeLanguage = "python" | "json"
export type { CompletionSource }

/** A language's CodeMirror support and its indent step (for wrapped lines). */
export type LanguageSupport = { extensions: () => Extension[]; indent: number }

export type CodeEditorImplProps = {
  value: string
  onChange?: (value: string) => void
  readOnly?: boolean
  label: string
  /** Id of the text that says which keys it takes. */
  describedBy?: string
  invalid?: boolean
  minHeight?: string
  /** ⌘S / Ctrl-S inside the editor. */
  onSave?: () => void
  completions?: CompletionSource
  /** Fired synchronously once CodeMirror mounts its EditorView into the DOM. */
  onReady?: () => void
}

const theme = EditorView.theme({
  "&": {
    color: "var(--foreground)",
    backgroundColor: "transparent",
    // On the type scale (mono identifiers and code are 0.75rem / 12px), with
    // a fixed 1.25rem line so CodeEditor can reserve its height while loading.
    fontSize: "0.75rem",
  },
  ".cm-content, .cm-gutter": { lineHeight: "1.25rem" },
  ".cm-content": {
    fontFamily: "var(--font-mono)",
    caretColor: "var(--foreground)",
    padding: "8px 0",
  },
  // The line beside the numbers runs to the frame, below a short text too.
  ".cm-scroller": { flexGrow: "1" },
  ".cm-gutters": {
    alignSelf: "stretch",
    height: "auto",
    backgroundColor: "transparent",
    color: "var(--placeholder)",
    border: "none",
    borderRight: "1px solid var(--border)",
    fontFamily: "var(--font-mono)",
  },
  // Before CodeMirror's first in-view DOM measurement (e.g. off-screen mount
  // or before web fonts settle), its HeightOracle estimates wrapped line
  // heights from a 14px/30ch heuristic that can over-estimate the gutter.
  // Hold unmeasured gutters on our 20px line grid until real measurement runs.
  "&[data-cm-unmeasured] .cm-gutters": {
    minHeight: "0 !important",
  },
  "&[data-cm-unmeasured] .cm-lineNumbers": {
    padding: "8px 0",
  },
  "&[data-cm-unmeasured] .cm-lineNumbers .cm-gutterElement:not(:first-child)": {
    height: "1.25rem !important",
    marginTop: "0 !important",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  // The current line, its number and the matching brackets show only while
  // the editor has focus: at rest there is no cursor to point at.
  "&.cm-focused .cm-activeLine": {
    backgroundColor: "var(--state-hover)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
  },
  "&.cm-focused .cm-activeLineGutter": {
    color: "var(--foreground)",
  },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--foreground)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection":
    {
      backgroundColor: "var(--code-selection) !important",
    },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "var(--code-selection)",
    outline: "1px solid var(--box-line)",
  },
  ".cm-tooltip": {
    zIndex: "50",
    overflow: "clip",
    backgroundColor: "var(--popover)",
    backgroundClip: "border-box",
    color: "var(--popover-foreground)",
    border: "1px solid var(--popup-line)",
    borderRadius: "var(--radius-lg)",
    boxShadow: "var(--popup-shadow)",
  },
  ".cm-tooltip-section:not(:first-child)": {
    borderTop: "1px solid var(--border)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > completion-section": {
    borderBottom: "1px solid var(--border)",
    color: "var(--muted-foreground)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--foreground)",
  },
  ".cm-tooltip-autocomplete-disabled ul li[aria-selected]": {
    backgroundColor: "var(--muted)",
    color: "var(--muted-foreground)",
  },
  ".cm-tooltip.cm-completionInfo": {
    marginLeft: "4px",
    marginRight: "4px",
  },
  ".cm-completionDetail": {
    color: "var(--muted-foreground)",
    fontStyle: "normal",
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--search-match)",
    outline: "1px solid var(--search-match-edge)",
    borderRadius: "var(--radius-xs)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "var(--search-match-active)",
    outline: "1px solid var(--search-match-edge)",
  },
  ".cm-panels": {
    backgroundColor: "var(--muted)",
    color: "var(--foreground)",
    fontFamily: "var(--font-sans)",
    fontSize: "0.75rem",
    borderColor: "var(--border)",
  },
  ".cm-panels.cm-panels-top": {
    borderBottom: "1px solid var(--border)",
  },
  ".cm-panels.cm-panels-bottom": {
    borderTop: "1px solid var(--border)",
  },
  ".cm-panel.cm-search": {
    position: "relative",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.375rem",
    padding: "0.5rem 2.5rem 0.5rem 0.625rem",
    fontSize: "0.75rem",
    "& br": {
      display: "block",
      flexBasis: "100%",
      width: "100%",
      height: "0",
    },
    "& input, & button, & label": {
      margin: "0",
    },
    "& .cm-textfield": {
      height: "1.75rem",
      minWidth: "0",
      width: "9.5rem",
      maxWidth: "100%",
      padding: "0 0.5rem",
      borderRadius: "var(--radius-md)",
      border: "1px solid var(--input)",
      backgroundColor: "var(--control)",
      backgroundClip: "padding-box",
      color: "var(--foreground)",
      fontFamily: "var(--font-sans)",
      fontSize: "0.875rem",
      lineHeight: "1.25rem",
      outline: "none",
      transition:
        "color var(--transition-duration-150) var(--ease-out), background-color var(--transition-duration-150) var(--ease-out), border-color var(--transition-duration-150) var(--ease-out), box-shadow var(--transition-duration-150) var(--ease-out)",
    },
    "& .cm-textfield::placeholder": {
      color: "var(--placeholder)",
    },
    "& .cm-textfield:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px var(--halo-field)",
    },
    "& .cm-button": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      height: "1.75rem",
      padding: "0 0.625rem",
      borderRadius: "var(--radius-md)",
      border: "1px solid var(--input)",
      backgroundImage: "none",
      backgroundColor: "var(--control)",
      backgroundClip: "padding-box",
      color: "var(--foreground)",
      fontFamily: "var(--font-sans)",
      fontSize: "0.75rem",
      fontWeight: "var(--font-weight-medium)",
      lineHeight: "1",
      cursor: "pointer",
      outline: "none",
      whiteSpace: "nowrap",
      transition:
        "color var(--transition-duration-150) var(--ease-out), background-color var(--transition-duration-150) var(--ease-out), border-color var(--transition-duration-150) var(--ease-out), box-shadow var(--transition-duration-150) var(--ease-out)",
    },
    "& .cm-button:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px var(--halo-field)",
    },
    "& label": {
      display: "inline-flex",
      alignItems: "center",
      gap: "0.375rem",
      fontSize: "0.75rem",
      lineHeight: "1rem",
      color: "var(--muted-foreground)",
      cursor: "pointer",
      userSelect: "none",
      whiteSpace: "nowrap",
    },
    "& input[type=checkbox]": {
      appearance: "none",
      WebkitAppearance: "none",
      width: "1rem",
      height: "1rem",
      flexShrink: "0",
      margin: "0",
      borderRadius: "var(--radius-checkbox)",
      border: "1px solid var(--box-line)",
      backgroundColor: "var(--control)",
      backgroundClip: "padding-box",
      color: "var(--primary-foreground)",
      display: "inline-grid",
      placeContent: "center",
      cursor: "pointer",
      outline: "none",
      transition:
        "color var(--transition-duration-150) var(--ease-out), background-color var(--transition-duration-150) var(--ease-out), border-color var(--transition-duration-150) var(--ease-out), box-shadow var(--transition-duration-150) var(--ease-out)",
    },
    "& input[type=checkbox]:checked": {
      borderColor: "transparent",
      backgroundColor: "var(--primary)",
    },
    "& input[type=checkbox]:checked::before": {
      content: '""',
      width: "0.3125rem",
      height: "0.5625rem",
      borderRight: "2px solid currentColor",
      borderBottom: "2px solid currentColor",
      transform: "rotate(45deg) translate(-0.5px, -1px)",
    },
    "& input[type=checkbox]:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px var(--halo-field)",
    },
    "& input[type=checkbox]:checked:focus-visible": {
      borderColor: "transparent",
      boxShadow: "none",
      outline: "2px solid var(--foreground)",
      outlineOffset: "2px",
    },
    "& [name=close]": {
      position: "absolute",
      top: "0.375rem",
      right: "0.375rem",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "1.75rem",
      height: "1.75rem",
      padding: "0",
      margin: "0",
      borderRadius: "var(--radius-md)",
      border: "1px solid transparent",
      backgroundColor: "transparent",
      color: "var(--muted-foreground)",
      fontSize: "1rem",
      lineHeight: "1",
      cursor: "pointer",
      outline: "none",
      transition:
        "color var(--transition-duration-150) var(--ease-out), background-color var(--transition-duration-150) var(--ease-out), border-color var(--transition-duration-150) var(--ease-out), box-shadow var(--transition-duration-150) var(--ease-out)",
    },
    "& [name=close]:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px var(--halo-field)",
    },
  },
  // Hover only where there is a pointer: a finger leaves it on what it tapped.
  "@media (hover: hover)": {
    ".cm-panel.cm-search": {
      "& .cm-textfield:hover:not(:focus-visible)": {
        borderColor: "var(--control-set-line)",
      },
      "& .cm-button:hover": {
        backgroundColor: "var(--control-hover)",
        color: "var(--foreground)",
      },
      "& label:hover": {
        color: "var(--foreground)",
      },
      "& input[type=checkbox]:hover:not(:checked)": {
        borderColor: "var(--box-line-hover)",
        backgroundColor: "var(--control-hover)",
      },
      "& input[type=checkbox]:checked:hover": {
        backgroundColor: "var(--primary-hover)",
      },
      "& [name=close]:hover": {
        backgroundColor: "var(--state-hover)",
        color: "var(--foreground)",
      },
    },
  },
  "@media (max-width: 639px), (pointer: coarse)": {
    ".cm-panel.cm-search": {
      padding: "0.5rem 3rem 0.5rem 0.5rem",
      gap: "0.5rem",
    },
    ".cm-panel.cm-search .cm-textfield": {
      height: "2.5rem",
      flex: "1 1 8rem",
      padding: "0 0.625rem",
      fontSize: "1rem",
      lineHeight: "1.5rem",
    },
    ".cm-panel.cm-search .cm-button": {
      minHeight: "2.5rem",
      padding: "0 0.75rem",
      fontSize: "0.875rem",
    },
    ".cm-panel.cm-search label": {
      minHeight: "2.5rem",
      paddingInline: "0.25rem",
      fontSize: "0.75rem",
    },
    ".cm-panel.cm-search [name=close]": {
      top: "0.25rem",
      right: "0.25rem",
      width: "2.5rem",
      height: "2.5rem",
      fontSize: "1.125rem",
    },
  },
})

const highlight = HighlightStyle.define([
  {
    tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword],
    color: "var(--syntax-keyword)",
  },
  { tag: [t.string, t.special(t.string)], color: "var(--syntax-string)" },
  { tag: [t.number, t.bool, t.null], color: "var(--syntax-number)" },
  {
    tag: [t.comment, t.lineComment],
    color: "var(--muted-foreground)",
    fontStyle: "italic",
  },
  {
    tag: t.function(t.definition(t.variableName)),
    color: "var(--syntax-fn)",
    fontWeight: "var(--font-weight-semibold)",
  },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    color: "var(--syntax-fn)",
  },
  {
    tag: t.definition(t.className),
    color: "var(--foreground)",
    fontWeight: "var(--font-weight-semibold)",
  },
  {
    tag: [t.operator, t.punctuation, t.bracket],
    color: "var(--muted-foreground)",
  },
  { tag: t.propertyName, color: "var(--foreground)" },
])

/**
 * Wrapped lines hang: a line that wraps continues one indent step to the
 * right of its own indentation, so the wrap reads as a continuation, not a
 * new line, and its line number stays alone on the first row (the gutter
 * row is the whole wrapped line, top-aligned on the 20px line).
 */
function hangingIndent(step: number): Extension {
  const cache = new Map<number, Decoration>()
  const lineDeco = (columns: number) => {
    let deco = cache.get(columns)
    if (!deco) {
      deco = Decoration.line({
        // .cm-line's own 6px left padding, plus the hang.
        attributes: {
          style: `padding-left: calc(6px + ${columns}ch); text-indent: -${columns}ch`,
        },
      })
      cache.set(columns, deco)
    }
    return deco
  }
  const build = (view: EditorView): DecorationSet => {
    const ranges = []
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to;) {
        const line = view.state.doc.lineAt(pos)
        const indent = /^[ \t]*/.exec(line.text)?.[0].length ?? 0
        ranges.push(lineDeco(indent + step).range(line.from))
        pos = line.to + 1
      }
    }
    return Decoration.set(ranges)
  }
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = build(view)
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged)
          this.decorations = build(update.view)
      }
    },
    { decorations: (plugin) => plugin.decorations }
  )
}

type EditorHandlers = {
  onChange?: (value: string) => void
  onSave?: () => void
  completions?: CompletionSource
}

const editorHandlers = new WeakMap<object, EditorHandlers>()

const BASIC_SETUP_EDITABLE = {
  foldGutter: false,
  highlightActiveLine: true,
  highlightActiveLineGutter: true,
  autocompletion: false,
  searchKeymap: true,
}

const BASIC_SETUP_READONLY = {
  foldGutter: false,
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
  autocompletion: false,
  searchKeymap: true,
}

const gutterMeasureGuard = ViewPlugin.fromClass(
  class {
    view: EditorView
    measured = false
    constructor(view: EditorView) {
      this.view = view
      view.dom.dataset.cmUnmeasured = "true"
    }
    update(update: ViewUpdate) {
      if (
        !this.measured &&
        update.view.inView &&
        (update.geometryChanged || update.heightChanged)
      ) {
        this.measured = true
        delete update.view.dom.dataset.cmUnmeasured
      }
    }
    destroy() {
      delete this.view.dom.dataset.cmUnmeasured
    }
  }
)

const invalidAttr = (invalid: boolean): Extension =>
  invalid ? EditorView.contentAttributes.of({ "aria-invalid": "true" }) : []

const THEME_ATTRS = ["data-gray", "data-theme", "data-contrast"] as const

/**
 * Mirrors nearest nested theme preview attributes (`.light`/`.dark`,
 * `data-gray`, `data-theme`, `data-contrast`) onto `outer` and
 * `data-sidebar-surface` onto a separate `inner` wrapper (never combining
 * `.light`/`.dark` with `data-sidebar-surface` on one element, R22).
 */
function syncTooltipHost(
  source: HTMLElement,
  outer: HTMLElement,
  inner: HTMLElement,
  inSidebarContext: boolean
): HTMLElement[] {
  let modeClass: "light" | "dark" | null = null
  const attrs: Record<(typeof THEME_ATTRS)[number], string | null> = {
    "data-gray": null,
    "data-theme": null,
    "data-contrast": null,
  }
  const observed: HTMLElement[] = []
  let insideSidebar = inSidebarContext
  for (
    let el = source.parentElement;
    el && el !== document.body && el !== document.documentElement;
    el = el.parentElement
  ) {
    let relevant = false
    if (
      !insideSidebar &&
      el.matches('[data-slot="sidebar-inner"], [data-sidebar-surface]')
    ) {
      insideSidebar = true
      relevant = true
    }
    if (modeClass === null) {
      if (el.classList.contains("dark")) {
        modeClass = "dark"
        relevant = true
      } else if (el.classList.contains("light")) {
        modeClass = "light"
        relevant = true
      }
    }
    for (const attr of THEME_ATTRS) {
      if (attrs[attr] === null && el.hasAttribute(attr)) {
        attrs[attr] = el.getAttribute(attr)
        relevant = true
      }
    }
    if (relevant) observed.push(el)
  }
  outer.classList.toggle("light", modeClass === "light")
  outer.classList.toggle("dark", modeClass === "dark")
  for (const attr of THEME_ATTRS) {
    const value = attrs[attr]
    if (value !== null) outer.setAttribute(attr, value)
    else outer.removeAttribute(attr)
  }
  if (insideSidebar) inner.setAttribute("data-sidebar-surface", "")
  else inner.removeAttribute("data-sidebar-surface")
  return observed
}

export default function CodeEditorImpl({
  value,
  onChange,
  support,
  readOnly = false,
  label,
  describedBy,
  invalid = false,
  minHeight = "16rem",
  onSave,
  completions,
  onReady,
}: CodeEditorImplProps & { support: LanguageSupport }) {
  const mobile = useIsMobile()
  const inSidebar = useInSidebarSurface()
  const [token] = useState(() => ({}))
  const [invalidCompartment] = useState(() => new Compartment())
  const [tooltipCompartment] = useState(() => new Compartment())
  const [editorView, setEditorView] = useState<EditorView | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const tooltipInnerRef = useRef<HTMLDivElement | null>(null)
  useIsomorphicLayoutEffect(() => {
    editorHandlers.set(token, { onChange, onSave, completions })
    return () => {
      editorHandlers.delete(token)
    }
  }, [token, onChange, onSave, completions])
  useEffect(
    () => () => {
      viewRef.current = null
    },
    []
  )
  // Mount CodeMirror tooltips in a body portal wrapper that propagates any
  // nested theme preview attributes and `data-sidebar-surface` (R22-safe).
  useEffect(() => {
    if (!editorView || typeof document === "undefined") return
    const outer = document.createElement("div")
    outer.dataset.slot = "cm-tooltip-portal"
    const inner = document.createElement("div")
    outer.appendChild(inner)
    document.body.appendChild(outer)
    tooltipInnerRef.current = inner
    const observed = syncTooltipHost(editorView.dom, outer, inner, inSidebar)
    const observer =
      observed.length > 0 && typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            syncTooltipHost(editorView.dom, outer, inner, inSidebar)
          })
        : null
    for (const el of observed) {
      observer?.observe(el, {
        attributes: true,
        attributeFilter: ["class", ...THEME_ATTRS, "data-sidebar-surface"],
      })
    }
    editorView.dispatch({
      effects: tooltipCompartment.reconfigure(tooltips({ parent: inner })),
    })
    return () => {
      tooltipInnerRef.current = null
      observer?.disconnect()
      outer.remove()
    }
  }, [editorView, inSidebar, tooltipCompartment])
  // Re-measure CodeMirror after web fonts (e.g. JetBrains Mono) finish loading
  // so gutter widths and wrapped line heights reflect the real mono metrics.
  useEffect(() => {
    const fonts = typeof document !== "undefined" ? document.fonts : undefined
    if (!fonts) return
    let cancelled = false
    const remeasure = () => {
      if (!cancelled) viewRef.current?.requestMeasure()
    }
    void fonts.ready.then(remeasure)
    fonts.addEventListener?.("loadingdone", remeasure)
    return () => {
      cancelled = true
      fonts.removeEventListener?.("loadingdone", remeasure)
    }
  }, [])
  // Sync external `value` updates (e.g. Undo / reset) synchronously before paint,
  // bypassing @uiw/react-codemirror's ~800ms TimeoutLatch deferral and stale closure.
  useIsomorphicLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (value !== view.state.doc.toString()) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: [ExternalChange.of(true)],
      })
    }
  }, [value])
  const hasSave = onSave !== undefined
  const hasCompletions = completions !== undefined
  const extensions = useMemo(
    () => [
      ...support.extensions(),
      tooltipCompartment.of(
        typeof document !== "undefined" ? tooltips({ parent: document.body }) : []
      ),
      theme,
      gutterMeasureGuard,
      syntaxHighlighting(highlight),
      EditorView.updateListener.of((vu) => {
        if (
          vu.docChanged &&
          !vu.transactions.some((tr) => tr.annotation(ExternalChange))
        ) {
          editorHandlers.get(token)?.onChange?.(vu.state.doc.toString())
        }
      }),
      // Phones scroll a long line sideways inside the editor instead of
      // wrapping it mid-identifier (a gutter leaves ~250px for code).
      ...(mobile
        ? []
        : [EditorView.lineWrapping, hangingIndent(support.indent)]),
      EditorView.contentAttributes.of({
        "aria-label": label,
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
        // An explicit tab stop: read-only content isn't focusable at all, and
        // axe doesn't count contenteditable as focusable, so the sideways
        // scrolling area on phones read as unreachable by keyboard
        // (scrollable-region-focusable).
        tabindex: "0",
      }),
      invalidCompartment.of([]),
      ...(hasCompletions
        ? [
            autocompletion({
              override: [
                (context) =>
                  editorHandlers.get(token)?.completions?.(context) ?? null,
              ],
            }),
          ]
        : []),
      keymap.of(
        hasSave
          ? [
              {
                key: "Mod-s",
                preventDefault: true,
                run: () => {
                  editorHandlers.get(token)?.onSave?.()
                  return true
                },
              },
            ]
          : []
      ),
    ],
    [
      support,
      label,
      describedBy,
      invalidCompartment,
      tooltipCompartment,
      hasCompletions,
      hasSave,
      mobile,
      token,
    ]
  )
  // Update aria-invalid via its own Compartment so validation flips never
  // trigger a full StateEffect.reconfigure (which destroys an open search panel).
  useIsomorphicLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: invalidCompartment.reconfigure(invalidAttr(invalid)),
    })
  }, [invalid, invalidCompartment])
  // @uiw/react-codemirror dispatches StateEffect.reconfigure.of(extensions) in
  // its own useEffect whenever `extensions`, `readOnly`, or `minHeight` changes
  // (e.g. resizing across the mobile breakpoint), resetting compartments back
  // to their base definitions. Re-apply both compartments after that effect.
  useEffect(() => {
    const view = editorView ?? viewRef.current
    if (!view) return
    void extensions
    void readOnly
    void minHeight
    view.dispatch({
      effects: invalidCompartment.reconfigure(invalidAttr(invalid)),
    })
  }, [editorView, extensions, readOnly, minHeight, invalid, invalidCompartment])
  useEffect(() => {
    const view = editorView ?? viewRef.current
    const parent = tooltipInnerRef.current
    if (!view || !parent) return
    void extensions
    void readOnly
    void minHeight
    view.dispatch({
      effects: tooltipCompartment.reconfigure(tooltips({ parent })),
    })
  }, [editorView, extensions, readOnly, minHeight, tooltipCompartment])
  return (
    <CodeMirror
      // As tall as the frame, also where a taller neighbour stretches it.
      className="grid h-full grid-cols-[minmax(0,1fr)]"
      value={value}
      editable={!readOnly}
      readOnly={readOnly}
      theme="none"
      minHeight={minHeight}
      // Tab leaves, as from any field: indenting with it, the editor was a
      // place the keyboard couldn't get out of, and each try edited the code.
      indentWithTab={false}
      basicSetup={readOnly ? BASIC_SETUP_READONLY : BASIC_SETUP_EDITABLE}
      onCreateEditor={(view) => {
        viewRef.current = view
        setEditorView(view)
        if (invalid) {
          view.dispatch({
            effects: invalidCompartment.reconfigure(invalidAttr(true)),
          })
        }
        onReady?.()
      }}
      extensions={extensions}
    />
  )
}
