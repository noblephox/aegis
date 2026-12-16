"use client"

// CodeEditor with the json grammar, loaded on demand by code-editor.tsx.
import { json } from "@codemirror/lang-json"
import { indentUnit } from "@codemirror/language"

import CodeEditorImpl, {
  type CodeEditorImplProps,
  type LanguageSupport,
} from "./code-editor-impl"

const support: LanguageSupport = {
  extensions: () => [json(), indentUnit.of("  ")],
  indent: 2,
}

export default function CodeEditorJson(props: CodeEditorImplProps) {
  return <CodeEditorImpl {...props} support={support} />
}
