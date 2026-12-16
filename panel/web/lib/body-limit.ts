/**
 * The `/api` proxy's body limit, counted on the bytes that actually stream through:
 * Content-Length alone lets a chunked body (or one longer than it claims) past it.
 */
/** A request body that errors once more than `max` bytes went through. */
export function capped(
  body: ReadableStream<Uint8Array>,
  max: number
): { body: ReadableStream<Uint8Array>; tooLarge: () => boolean } {
  let seen = 0
  let over = false
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength
        if (seen > max) {
          over = true
          controller.error(new Error("request body too large"))
        } else controller.enqueue(chunk)
      },
    })
  )
  return { body: counted, tooLarge: () => over }
}
