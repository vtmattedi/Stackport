import { useState, type ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { useCloseWatcher } from "../hooks/useCloseWatcher";
import { cn } from "../lib/utils";

const EMPTY_VALUE = "__stackport_empty_select_value__";

export interface AppSelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}

interface AppSelectProps {
  id?: string;
  value: string;
  onValueChange?: (value: string) => void;
  options: AppSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  size?: "sm" | "default";
  /** For a select without a visible label. */
  ariaLabel?: string;
}

interface ActionSelectProps extends AppSelectProps {
  action: ReactNode;
}

function toRadixValue(value: string): string {
  return value === "" ? EMPTY_VALUE : value;
}

function fromRadixValue(value: string): string {
  return value === EMPTY_VALUE ? "" : value;
}

export function AppSelect({
  id,
  value,
  onValueChange,
  options,
  placeholder = "Select",
  disabled,
  className,
  triggerClassName,
  ariaLabel,
  size,
}: AppSelectProps) {
  const [open, setOpen] = useState(false);
  useCloseWatcher(open, () => setOpen(false));
  return (
    <Select
      open={open}
      onOpenChange={setOpen}
      value={toRadixValue(value)}
      onValueChange={(nextValue) => {
        // Radix's hidden form select can emit an empty value while async options mount.
        // An intentional empty selection always uses EMPTY_VALUE.
        if (nextValue) onValueChange?.(fromRadixValue(nextValue));
      }}
      disabled={disabled}
    >
      <SelectTrigger aria-label={ariaLabel} id={id} size={size} className={cn("app-select-trigger", triggerClassName, className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {options.map((option) => (
          <SelectItem
            key={option.value || EMPTY_VALUE}
            value={toRadixValue(option.value)}
            disabled={option.disabled}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ActionSelect({ action, className, ...props }: ActionSelectProps) {
  return (
    <div className={cn("app-action-select", className)}>
      <AppSelect {...props} />
      {action}
    </div>
  );
}
