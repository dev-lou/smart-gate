"use client";

import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { useId } from "react";

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
  /** Compact form, for a toolbar. */
  inline?: boolean;
}

/**
 * A labeled switch on Base UI Switch. The whole row is the label, so a tap on
 * the words works as well as a tap on the track.
 */
export default function Switch({
  checked,
  onCheckedChange,
  label,
  hint,
  disabled = false,
  inline = false,
}: SwitchProps) {
  const id = useId();

  return (
    <label
      htmlFor={id}
      className={`ui-switch-row${inline ? " is-inline" : ""}${disabled ? " is-disabled" : ""}`}
    >
      <span className="ui-switch-copy">
        <span className="ui-switch-label">{label}</span>
        {hint && !inline && <span className="ui-switch-hint">{hint}</span>}
      </span>
      <BaseSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className="ui-switch"
      >
        <BaseSwitch.Thumb className="ui-switch-thumb" />
      </BaseSwitch.Root>
    </label>
  );
}
