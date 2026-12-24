import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

/** Heights come from --control-h, so a button always lines up with the field beside it, and grows to 44px on a phone. */
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border border-transparent text-sm font-medium whitespace-nowrap no-underline transition-colors select-none disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-[var(--brand-hover)]",
        destructive: "bg-[var(--danger-solid)] text-white hover:brightness-110",
        outline: "border-border bg-card text-foreground hover:bg-accent",
        "outline-destructive": "border-destructive/40 bg-transparent text-destructive hover:bg-destructive/10",
        secondary: "bg-secondary text-secondary-foreground hover:brightness-125",
        ghost: "bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
        link: "h-auto! p-0! text-link underline-offset-4 hover:underline",
      },
      size: {
        default: "h-[var(--control-h)] px-3.5",
        sm: "h-[var(--control-h-sm)] gap-1.5 px-3 text-[13px]",
        xs: "h-7 gap-1.5 px-2 text-[13px] max-md:h-9 max-md:px-3 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-11 px-5",
        icon: "size-[var(--control-h)]",
        "icon-sm": "size-[var(--control-h-sm)]",
        "icon-xs": "size-7 max-md:size-9 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
      // After the spread: a Radix trigger wrapping this button (asChild) passes its own
      // data-slot, which would otherwise drop every [data-slot="button"] style.
      data-slot="button"
    />
  )
}

export { Button, buttonVariants }
