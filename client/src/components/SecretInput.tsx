import { useEffect, useState, type ComponentProps } from "react";
import { Eye, EyeOff, X } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function SecretInput({ value, onChange, clearable = false, autoComplete = "off", ...props }: Omit<ComponentProps<"input">, "value" | "onChange" | "type"> & {
  value: string;
  onChange: (value: string) => void;
  clearable?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => { if (!value) setVisible(false); }, [value]);

  return <div className="flex min-w-0 items-center gap-2">
    <Input {...props} type={visible ? "text" : "password"} autoComplete={autoComplete} spellCheck={false}
      value={value} onChange={(event) => onChange(event.target.value)} />
    <Button type="button" size="icon" variant="ghost" aria-label={visible ? "Hide secret" : "Show secret"}
      aria-controls={props.id} aria-pressed={visible} disabled={props.disabled} className="touch-icon" onClick={() => setVisible(!visible)}>
      {visible ? <EyeOff size={16} /> : <Eye size={16} />}
    </Button>
    {clearable && <Button type="button" size="icon" variant="ghost" aria-label="Clear secret" aria-controls={props.id}
      disabled={props.disabled || !value} className="touch-icon" onClick={() => onChange("")}><X size={15} /></Button>}
  </div>;
}
