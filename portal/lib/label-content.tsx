import * as React from "react"

/**
 * Gives bare text beside an icon its own element, for a Button's or Toggle's
 * children. CSS counts elements, not text, so an icon and a bare word would
 * otherwise get the sides of an icon alone.
 */
export function labelContent(children: React.ReactNode) {
  const isText = (part: React.ReactNode) =>
    typeof part === "string" || typeof part === "number"
  const parts = React.Children.toArray(children)
  if (parts.every(isText)) return children
  const content: React.ReactNode[] = []
  let text = ""
  const flush = () => {
    if (text.trim()) content.push(<span key={content.length}>{text}</span>)
    text = ""
  }
  for (const part of parts) {
    if (isText(part)) {
      text += part
    } else {
      flush()
      content.push(part)
    }
  }
  flush()
  return content
}
