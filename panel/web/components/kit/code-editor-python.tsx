"use client"

// CodeEditor with the python grammar, loaded on demand by code-editor.tsx.
import { python } from "@codemirror/lang-python"
import { indentUnit } from "@codemirror/language"

import CodeEditorImpl, {
  type CodeEditorImplProps,
  type LanguageSupport,
} from "./code-editor-impl"

const support: LanguageSupport = {
  // PEP 8: Enter after a colon indents four spaces.
  extensions: () => [python(), indentUnit.of("    ")],
  indent: 4,
}

export default function CodeEditorPython(props: CodeEditorImplProps) {
  return <CodeEditorImpl {...props} support={support} />
}
