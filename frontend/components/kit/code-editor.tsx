"use client"

import { type CSSProperties, useCallback, useId, useState } from "react"
import dynamic from "next/dynamic"

import { cn } from "@/lib/utils"

import type { CodeLanguage, CompletionSource } from "./code-editor-impl"

export type { CodeLanguage, CompletionSource } from "./code-editor-impl"

/**
 * CodeMirror is ~150 kB gzipped: it loads only on the screens that render a
 * CodeEditor, in its own chunk, never in the shared bundle; each language's
 * grammar is a chunk of its own. Until then the frame shows the code itself, in
 * plain ink on the editor's lines: no placeholder after the page's own, and
 * nothing under the editor moves when CodeMirror arrives.
 */
const loading = () => (
  // A live region reads its contents, not its label.
  <span role="status" className="sr-only">
    Loading the editor...
  </span>
)

const Impl = {
  // Turbopack wants each call's options as a literal.
  python: dynamic(() => import("./code-editor-python"), {
    ssr: false,
    loading,
  }),
  json: dynamic(() => import("./code-editor-json"), { ssr: false, loading }),
} satisfies Record<CodeLanguage, unknown>

/**
 * Mirrors CodeMirror's gutter + wrapped line geometry (12px mono on a 20px line,
 * 8px vertical padding, hanging indent on md+) so the code stands where the editor
 * will put it, wrapped lines too, while the dynamic chunk loads.
 */
const INDENT_STEP: Record<CodeLanguage, number> = { python: 4, json: 2 }
const MAX_RESERVE_LINES = 23

/**
 * A framed code editor (CodeMirror 6), coloured from the panel's tokens.
 * `readOnly` for built-ins and published versions. Tab moves on to the next
 * field, as everywhere; ⌘] / Ctrl-] indents and ⌘[ / Ctrl-[ outdents (Enter
 * keeps the indent). ⌘S / Ctrl-S calls `onSave`.
 *
 *   <CodeEditor label="Transform" language="python" value={code} onChange={setCode} />
 */
export function CodeEditor({
  value,
  onChange,
  language = "python",
  readOnly = false,
  label,
  minHeight,
  onSave,
  completions,
  invalid = false,
  className,
}: {
  value: string
  onChange?: (value: string) => void
  language?: CodeLanguage
  readOnly?: boolean
  /** The editor's accessible name. */
  label: string
  /** CSS length; default 16rem. The frame grows to fit the code. */
  minHeight?: string
  onSave?: () => void
  /** Extra completions (an API the code may call), on top of the language's own. */
  completions?: CompletionSource
  invalid?: boolean
  className?: string
}) {
  // Read-only code ends at its last line, not on an empty numbered one.
  const shown = readOnly ? value.replace(/\n+$/, "") : value
  const allLines = shown.split("\n")
  const reserveLines = allLines.slice(0, MAX_RESERVE_LINES)
  const [readyLang, setReadyLang] = useState<CodeLanguage | null>(null)
  const ready = readyLang === language
  const handleReady = useCallback(() => setReadyLang(language), [language])
  // Reserve the final height before CodeMirror loads, so nothing jumps.
  const Editor = Impl[language]
  const keysId = useId()
  const step = INDENT_STEP[language]
  return (
    <div
      data-slot="code-editor"
      data-code-editor-save={onSave ? "true" : undefined}
      data-invalid={invalid || undefined}
      translate="no"
      className={cn(
        "relative grid min-w-0 grid-cols-[minmax(0,1fr)] overflow-clip rounded-lg border border-input bg-control bg-clip-border shadow-control transition-[color,background-color,border-color,box-shadow] duration-150 ease-out not-has-[.cm-search:focus-within]:focus-within:border-ring not-has-[.cm-search:focus-within]:focus-within:ring-3 not-has-[.cm-search:focus-within]:focus-within:ring-halo",
        !readOnly &&
          !invalid &&
          "hover:not-focus-within:border-control-set-line",
        readOnly && "border-transparent bg-control-readonly",
        invalid &&
          "border-danger-line not-has-[.cm-search:focus-within]:focus-within:border-danger-line",
        className
      )}
    >
      {readOnly ? null : (
        <span id={keysId} className="sr-only">
          Tab leaves the editor. Command or Control and ] indents.
        </span>
      )}
      {ready ? null : (
        <div
          aria-hidden="true"
          data-slot="code-editor-sizer"
          // CodeMirror's own size: `text-xs` is 13px in a card's content.
          style={{ minHeight: minHeight ?? "16rem", fontSize: "0.75rem" }}
          className="pointer-events-none col-start-1 row-start-1 flex min-w-0 font-mono text-xs leading-5 select-none"
        >
          {/* As wide as the last number; a line's own number stands with it. */}
          <div className="min-w-5 shrink-0 border-r border-border py-2 pr-[3px] pl-[5px] text-right whitespace-nowrap">
            <span className="invisible">{allLines.length}</span>
          </div>
          <div className="min-w-0 flex-1 py-2">
            {reserveLines.map((line, index) => {
              const cols = (/^[ \t]*/.exec(line)?.[0].length ?? 0) + step
              const style = {
                "--cm-pl": `calc(6px + ${cols}ch)`,
                "--cm-ti": `-${cols}ch`,
              } as CSSProperties
              return (
                <div key={index} style={style} className="relative">
                  <span className="absolute right-[calc(100%+4px)] text-placeholder">
                    {index + 1}
                  </span>
                  <div className="min-h-5 overflow-hidden pr-0.5 pl-1.5 whitespace-pre md:overflow-visible md:pl-(--cm-pl) md:[text-indent:var(--cm-ti)] md:[overflow-wrap:anywhere] md:whitespace-break-spaces">
                    {line || "\u200b"}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
      <div className="col-start-1 row-start-1 min-w-0">
        <Editor
          value={shown}
          onChange={onChange}
          readOnly={readOnly}
          label={label}
          describedBy={readOnly ? undefined : keysId}
          invalid={invalid}
          minHeight={minHeight}
          onSave={onSave}
          completions={completions}
          onReady={handleReady}
        />
      </div>
    </div>
  )
}
