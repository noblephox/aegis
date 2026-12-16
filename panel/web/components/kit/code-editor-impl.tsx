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
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view"
import { tags as t } from "@lezer/highlight"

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
    // On the type scale (mono identifiers and code are 12px), with a fixed
    // 20px line so CodeEditor can reserve the editor's height while it loads.
    fontSize: "12px",
  },
  ".cm-content, .cm-gutter": { lineHeight: "20px" },
  ".cm-content": {
    fontFamily: "var(--font-mono)",
    caretColor: "var(--foreground)",
    padding: "8px 0",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--muted-foreground)",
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
    height: "20px !important",
    marginTop: "0 !important",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  // The current line shows only while the editor has focus.
  "&.cm-focused .cm-activeLine": {
    backgroundColor: "var(--state-hover)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--foreground)",
  },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--foreground)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection":
    {
      backgroundColor: "var(--code-selection) !important",
    },
  ".cm-matchingBracket": {
    backgroundColor: "var(--code-selection)",
    outline: "1px solid var(--box-line)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    border:
      "1px solid color-mix(in oklab, var(--foreground) var(--popup-edge), transparent)",
    borderRadius: "var(--radius-lg)",
    boxShadow: "var(--popup-shadow)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--foreground)",
  },
  ".cm-completionDetail": {
    color: "var(--muted-foreground)",
    fontStyle: "normal",
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--search-match)",
    outline: "1px solid var(--search-match-edge)",
    borderRadius: "2px",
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
      color: "var(--foreground)",
      fontFamily: "var(--font-sans)",
      fontSize: "0.8125rem",
      lineHeight: "1.25rem",
      outline: "none",
      transition:
        "color 150ms cubic-bezier(0.22,1,0.36,1), background-color 150ms cubic-bezier(0.22,1,0.36,1), border-color 150ms cubic-bezier(0.22,1,0.36,1), box-shadow 150ms cubic-bezier(0.22,1,0.36,1)",
    },
    "& .cm-textfield::placeholder": {
      color: "var(--placeholder)",
    },
    "& .cm-textfield:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent)",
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
      color: "var(--foreground)",
      fontFamily: "var(--font-sans)",
      fontSize: "0.75rem",
      fontWeight: "500",
      lineHeight: "1",
      cursor: "pointer",
      outline: "none",
      whiteSpace: "nowrap",
      transition:
        "color 150ms cubic-bezier(0.22,1,0.36,1), background-color 150ms cubic-bezier(0.22,1,0.36,1), border-color 150ms cubic-bezier(0.22,1,0.36,1), box-shadow 150ms cubic-bezier(0.22,1,0.36,1)",
    },
    "& .cm-button:hover": {
      backgroundColor: "var(--control-hover)",
      color: "var(--foreground)",
    },
    "& .cm-button:active": {
      backgroundImage: "none",
      backgroundColor: "var(--control-hover)",
    },
    "& .cm-button:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent)",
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
    "& label:hover": {
      color: "var(--foreground)",
    },
    "& input[type=checkbox]": {
      appearance: "none",
      WebkitAppearance: "none",
      width: "1rem",
      height: "1rem",
      flexShrink: "0",
      margin: "0",
      borderRadius: "4px",
      border: "1px solid color-mix(in oklab, var(--foreground) 46%, transparent)",
      backgroundColor: "var(--control)",
      color: "var(--primary-foreground)",
      display: "inline-grid",
      placeContent: "center",
      cursor: "pointer",
      outline: "none",
      transition:
        "color 150ms cubic-bezier(0.22,1,0.36,1), background-color 150ms cubic-bezier(0.22,1,0.36,1), border-color 150ms cubic-bezier(0.22,1,0.36,1), box-shadow 150ms cubic-bezier(0.22,1,0.36,1)",
    },
    "& input[type=checkbox]:hover:not(:checked)": {
      borderColor: "color-mix(in oklab, var(--foreground) 60%, transparent)",
      backgroundColor: "var(--control-hover)",
    },
    "& input[type=checkbox]:checked": {
      borderColor: "var(--primary)",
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
      boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent)",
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
        "color 150ms cubic-bezier(0.22,1,0.36,1), background-color 150ms cubic-bezier(0.22,1,0.36,1), border-color 150ms cubic-bezier(0.22,1,0.36,1), box-shadow 150ms cubic-bezier(0.22,1,0.36,1)",
    },
    "& [name=close]:hover": {
      backgroundColor: "var(--state-hover)",
      color: "var(--foreground)",
    },
    "& [name=close]:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent)",
    },
  },
  ":where(.dark, .dark *):not(:where(.light, .light *)) & .cm-panel.cm-search .cm-textfield":
    {
      backgroundColor: "var(--control)",
    },
  ":where(.dark, .dark *):not(:where(.light, .light *)) & .cm-panel.cm-search .cm-button":
    {
      backgroundColor: "var(--control)",
    },
  ":where(.dark, .dark *):not(:where(.light, .light *)) & .cm-panel.cm-search .cm-button:hover":
    {
      backgroundColor: "var(--control-hover)",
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
      fontSize: "0.8125rem",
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
    fontWeight: "600",
  },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    color: "var(--syntax-fn)",
  },
  {
    tag: t.definition(t.className),
    color: "var(--foreground)",
    fontWeight: "600",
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
  const [token] = useState(() => ({}))
  const [invalidCompartment] = useState(() => new Compartment())
  const viewRef = useRef<EditorView | null>(null)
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
  // Update aria-invalid via its own Compartment so validation flips never
  // trigger a full StateEffect.reconfigure (which destroys an open search panel).
  useIsomorphicLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: invalidCompartment.reconfigure(invalidAttr(invalid)),
    })
  }, [invalid, invalidCompartment])
  const hasSave = onSave !== undefined
  const hasCompletions = completions !== undefined
  const extensions = useMemo(
    () => [
      ...support.extensions(),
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
      hasCompletions,
      hasSave,
      mobile,
      token,
    ]
  )
  return (
    <CodeMirror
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
