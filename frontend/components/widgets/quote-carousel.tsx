"use client"

import { useEffect, useState } from "react"
import { ArrowLeftIcon, ArrowRightIcon, StarIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"

type Quote = {
  key: string
  author: string
  text: string
  /** Out of five. */
  rating?: number
}

/**
 * Every quote lies over the others and shares their lines, so its parts stay
 * at one height. The first line leaves room for the controls.
 */
const SLIDE =
  "col-span-2 col-start-1 row-span-full row-start-1 grid min-w-0 grid-cols-subgrid grid-rows-subgrid"
const AUTHOR = "col-start-1 text-sm font-medium [overflow-wrap:anywhere]"
const TEXT =
  "col-span-2 min-h-[4.5em] text-sm text-muted-foreground [overflow-wrap:anywhere]"

/**
 * The room a quote needs, without showing or saying it, so the carousel is as
 * tall as its longest quote and nothing below moves.
 */
function QuoteRoom({
  quote,
  hasRatings,
}: {
  quote: Quote
  hasRatings: boolean
}) {
  return (
    <div aria-hidden className={cn(SLIDE, "invisible")}>
      {hasRatings ? <div className="h-3.5" /> : null}
      <div
        data-text={quote.author}
        className={cn(AUTHOR, "before:content-[attr(data-text)]")}
      />
      <p
        data-text={quote.text}
        className={cn(TEXT, "before:content-[attr(data-text)]")}
      />
    </div>
  )
}

function QuoteSlide({
  quote,
  hasRatings,
  inert = false,
}: {
  quote: Quote
  hasRatings: boolean
  inert?: boolean
}) {
  return (
    <>
      {hasRatings ? (
        quote.rating !== undefined ? (
          <div
            role={inert ? undefined : "img"}
            aria-label={inert ? undefined : `${quote.rating} out of 5`}
            className="flex h-3.5 items-center gap-0.5"
          >
            {[1, 2, 3, 4, 5].map((star) => (
              <StarIcon
                key={star}
                aria-hidden
                className={cn(
                  "size-3.5",
                  star <= quote.rating!
                    ? "fill-current"
                    : "text-placeholder"
                )}
              />
            ))}
          </div>
        ) : (
          <div aria-hidden className="h-3.5" />
        )
      ) : null}
      <div className={AUTHOR}>{quote.author}</div>
      <p className={TEXT}>{quote.text}</p>
    </>
  )
}

/**
 * Reviews or comments, one at a time: the rating, who said it, what they
 * said, and arrows to step through. The arrows share the first line; the
 * text has the full width and is never cut. The text cross-fades (not under
 * reduced motion); the count is announced as it changes.
 */
export function QuoteCarousel({
  label,
  quotes,
  className,
}: {
  /** Names the region: "Customer reviews". */
  label: string
  quotes: readonly Quote[]
  className?: string
}) {
  const [state, setState] = useState<{
    index: number
    prev: number | null
    dir: -1 | 0 | 1
    seq: number
  }>({
    index: 0,
    prev: null,
    dir: 0,
    seq: 0,
  })
  const activeIndex =
    quotes.length > 0 ? Math.min(state.index, quotes.length - 1) : 0
  const quote = quotes[activeIndex]
  const prevQuote =
    state.prev !== null &&
    state.prev < quotes.length &&
    state.prev !== activeIndex
      ? quotes[state.prev]
      : undefined
  const hasRatings = quotes.some((item) => item.rating !== undefined)

  useEffect(() => {
    if (state.prev === null) return
    const timer = window.setTimeout(() => {
      setState((current) =>
        current.seq === state.seq ? { ...current, prev: null } : current
      )
    }, 240)
    return () => window.clearTimeout(timer)
  }, [state.prev, state.seq])

  if (!quote) return null
  const step = (by: -1 | 1) => {
    if (quotes.length <= 1) return
    setState((current) => {
      const cur = Math.min(current.index, quotes.length - 1)
      return {
        index: (cur + by + quotes.length) % quotes.length,
        prev: cur,
        dir: by,
        seq: current.seq + 1,
      }
    })
  }
  return (
    <section
      aria-label={label}
      data-slot="quote-carousel"
      className={className}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
        <div
          className={cn(
            "col-span-2 col-start-1 row-start-1 grid min-w-0 grid-cols-subgrid gap-y-2 overflow-hidden",
            hasRatings ? "grid-rows-[auto_auto_auto]" : "grid-rows-[auto_auto]"
          )}
        >
          {quotes.map((item) => (
            <QuoteRoom key={item.key} quote={item} hasRatings={hasRatings} />
          ))}
          {prevQuote ? (
            <div
              key={`out-${state.seq}-${prevQuote.key}`}
              aria-hidden
              className={cn(
                SLIDE,
                "pointer-events-none animate-out duration-200 ease-out fade-out-0 fill-mode-forwards select-none motion-reduce:hidden",
                state.dir === 1 && "slide-out-to-left-2",
                state.dir === -1 && "slide-out-to-right-2"
              )}
              onAnimationEnd={() =>
                setState((current) =>
                  current.seq === state.seq
                    ? { ...current, prev: null }
                    : current
                )
              }
            >
              <QuoteSlide quote={prevQuote} hasRatings={hasRatings} inert />
            </div>
          ) : null}
          <div
            // Remounts on change, so the entrance animation replays.
            key={`in-${state.seq}-${quote.key}`}
            className={cn(
              SLIDE,
              state.dir !== 0 &&
                "animate-in duration-200 ease-out fade-in-0 motion-reduce:animate-none",
              state.dir === 1 && "slide-in-from-right-2",
              state.dir === -1 && "slide-in-from-left-2"
            )}
          >
            <QuoteSlide quote={quote} hasRatings={hasRatings} />
          </div>
        </div>
        <div className="relative col-start-2 row-start-1 flex items-center gap-1 self-start pointer-coarse:gap-4">
          {quotes.length > 1 ? (
            <span
              aria-hidden
              data-slot="quote-counter"
              className="mr-1 text-xs text-muted-foreground tabular-nums"
            >
              {num(activeIndex + 1)} / {num(quotes.length)}
            </span>
          ) : null}
          <Button
            type="button"
            aria-label="Previous"
            size="icon"
            variant="outline"
            disabled={quotes.length <= 1}
            onClick={() => step(-1)}
          >
            <ArrowLeftIcon aria-hidden />
          </Button>
          <Button
            type="button"
            aria-label="Next"
            size="icon"
            variant="outline"
            disabled={quotes.length <= 1}
            onClick={() => step(1)}
          >
            <ArrowRightIcon aria-hidden />
          </Button>
        </div>
      </div>
      <p aria-live="polite" className="sr-only">
        {num(activeIndex + 1)} of {num(quotes.length)}
      </p>
    </section>
  )
}
