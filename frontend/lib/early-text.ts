/** A field with text React does not know: typed, or restored by the browser, before hydration. */
export type EarlyText = {
  field: HTMLInputElement | HTMLTextAreaElement
  text: string
  start: number | null
  end: number | null
}

/** Such a field's text, or null. For an effect on mount: the next render puts the field back. */
export function readEarlyText(field: EarlyText["field"]): EarlyText | null {
  if (field.value === field.defaultValue) return null
  return {
    field,
    text: field.value,
    start: field.selectionStart,
    end: field.selectionEnd,
  }
}

/**
 * Hands such texts to their fields' `onChange`. After the effect: inside it
 * React cannot render at once, and would write the old text back first, which
 * moves the caret to the end.
 */
export function handOver(typed: EarlyText[]) {
  if (typed.length > 0) queueMicrotask(() => typed.forEach(replay))
}

/**
 * React has recorded the text as the value already and would ignore a bare
 * `input` event, so the field goes back to its served text first.
 */
function replay({ field, text, start, end }: EarlyText) {
  field.value = field.defaultValue
  // The prototype's setter: React does not see this one.
  Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(field),
    "value"
  )?.set?.call(field, text)
  if (start !== null && field === document.activeElement)
    field.setSelectionRange(start, end)
  field.dispatchEvent(new Event("input", { bubbles: true }))
}
