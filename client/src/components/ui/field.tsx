import * as React from "react"

import { cn } from "@/lib/utils"
import { Hint } from "./text"

/**
 * A label, its control, and what to say about it. `hint` explains; `error` replaces the hint when something is wrong.
 * Pass the control's id as `htmlFor`. A hint or error is available at `${htmlFor}-help`.
 */
function Field({ label, hint, error, htmlFor, optional, className, children }: {
  label: React.ReactNode
  hint?: React.ReactNode
  error?: React.ReactNode
  htmlFor?: string
  optional?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <div data-slot="field" className={cn("grid min-w-0 content-start gap-1.5", className)}>
      <label htmlFor={htmlFor} className="flex flex-wrap items-baseline gap-x-1.5 text-[13px] font-medium text-[var(--dim)]">
        {label}
        {optional && <span className="font-normal opacity-80">(optional)</span>}
      </label>
      {children}
      {error ? <Hint id={htmlFor && `${htmlFor}-help`} role="alert" className="text-destructive">{error}</Hint>
        : hint ? <Hint id={htmlFor && `${htmlFor}-help`}>{hint}</Hint> : null}
    </div>
  )
}

/** A checkbox, switch or radio with the sentence that goes with it; the whole row is the click target. */
function CheckRow({ control, title, hint, htmlFor, className }: {
  control: React.ReactNode
  title: React.ReactNode
  hint?: React.ReactNode
  htmlFor?: string
  className?: string
}) {
  return (
    <label htmlFor={htmlFor} className={cn("flex min-h-11 cursor-pointer items-start gap-2.5 text-sm leading-snug md:min-h-0", className)}>
      <span className="mt-0.5 flex shrink-0">{control}</span>
      <span className="grid gap-0.5">
        <span>{title}</span>
        {hint && <span className="text-[13px] leading-relaxed text-[var(--dim)]">{hint}</span>}
      </span>
    </label>
  )
}

export { Field, CheckRow }
