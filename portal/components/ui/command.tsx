"use client"

import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import { cn } from "cn"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { SearchIcon, CheckIcon } from "lucide-react"

const CommandSurfaceContext = React.createContext<"card" | "popover">("card")

function Command({
  className,
  surface,
  ...props
}: React.ComponentProps<typeof CommandPrimitive> & {
  surface?: "card" | "popover"
}) {
  const inheritedSurface = React.useContext(CommandSurfaceContext)
  const resolvedSurface = surface ?? inheritedSurface
  return (
    <CommandSurfaceContext value={resolvedSurface}>
      <CommandPrimitive
        data-slot="command"
        className={cn(
          "flex size-full min-h-0 flex-col overflow-clip",
          resolvedSurface === "popover"
            ? "rounded-[inherit] bg-popover text-popover-foreground"
            : "surface rounded-xl",
          className
        )}
        {...props}
      />
    </CommandSurfaceContext>
  )
}

function CommandDialog({
  title = "Command palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string
  description?: string
  className?: string
  showCloseButton?: boolean
  children: React.ReactNode
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn(
          "top-[min(18dvh,8rem)] flex max-h-[min(32rem,calc(100dvh-2rem-min(18dvh,8rem)))] origin-top translate-y-0 flex-col gap-0 overflow-clip rounded-xl p-0 [&>[data-slot=dialog-close]]:top-2 [&>[data-slot=dialog-close]]:right-2",
          className
        )}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <CommandSurfaceContext value="popover">{children}</CommandSurfaceContext>
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div
      data-slot="command-input-wrapper"
      className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3"
    >
      <SearchIcon
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <CommandPrimitive.Input
        ref={ref}
        data-slot="command-input"
        className={cn(
          "flex h-11 w-full bg-transparent text-sm outline-hidden placeholder:text-placeholder disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity) in-data-[slot=dialog-content]:group-has-[>[data-slot=dialog-close]]/dialog-content:pr-9 max-sm:text-base pointer-coarse:text-base",
          className
        )}
        {...props}
      />
    </div>
  )
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  const surface = React.useContext(CommandSurfaceContext)
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        "no-scrollbar h-[min(var(--cmdk-list-height),18rem)] max-h-72 min-h-0 flex-1 scroll-py-1 overflow-x-hidden overflow-y-auto in-data-[slot=dialog-content]:overscroll-contain p-1 outline-hidden transition-[height] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] supports-[animation-timeline:scroll()]:scroll-fade-y [--scroll-fade-reveal:--spacing(3)] [--scroll-fade-size:--spacing(3)] [&_[cmdk-list-sizer]]:flex [&_[cmdk-list-sizer]]:flex-col [&_[cmdk-list-sizer]]:gap-0.5 [&_[cmdk-group]:not([hidden])~[cmdk-group]:not([hidden])]:mt-1 [&_[cmdk-group]:not([hidden])~[cmdk-group]:not([hidden])]:border-t [&_[cmdk-group]:not([hidden])~[cmdk-group]:not([hidden])]:border-border [&_[cmdk-group]:not([hidden])~[cmdk-group]:not([hidden])]:pt-1",
        surface === "popover" && "overscroll-contain",
        className
      )}
      {...props}
    />
  )
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn(
        "px-3 py-5 text-center text-sm leading-5 text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-clip p-0 text-foreground [&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col [&_[cmdk-group-items]]:gap-0.5 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function CommandItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "group/command-item relative flex min-h-8 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm outline-hidden transition-colors duration-75 select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-(--disabled-opacity) data-selected:bg-accent data-selected:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='text-'])]:text-muted-foreground [&_svg]:transition-colors [&_svg]:duration-75 [&_svg:not([class*='size-'])]:size-4 data-selected:[&_svg:not([class*='text-'])]:text-accent-foreground",
        className
      )}
      {...props}
    >
      {children}
      <CheckIcon className="ml-auto size-3.5 opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" />
    </CommandPrimitive.Item>
  )
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "ml-auto shrink-0 pl-3 text-xs tracking-normal text-muted-foreground tabular-nums group-data-selected/command-item:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
