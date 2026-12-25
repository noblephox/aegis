"use client"

import { useColorTheme } from "@/components/theme-provider"
import { MODE_ICON } from "@/components/kit/theme-switcher"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { inSentence } from "@/lib/format"

/**
 * Toggles Light and Dark. The `d` key flips between Light and Dark from
 * anywhere (ThemeProvider).
 */
export function ThemeToggle() {
  const { mode, setMode, modes } = useColorTheme()
  const index = modes.findIndex((item) => item.id === mode)
  const current = modes[index]
  const next = modes[(index + 1) % modes.length]
  const Icon = MODE_ICON[mode]

  return (
    <Tooltip>
      <TooltipTrigger
        // A click changes the mode the tooltip names: it stays to say so.
        closeOnClick={false}
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Mode: ${current.label}. Switch to ${inSentence(next.label)}.`}
            aria-keyshortcuts="D"
            onClick={() => setMode(next.id)}
          />
        }
      >
        <Icon aria-hidden />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        Mode: {current.label}
        <Kbd>D</Kbd>
      </TooltipContent>
    </Tooltip>
  )
}
