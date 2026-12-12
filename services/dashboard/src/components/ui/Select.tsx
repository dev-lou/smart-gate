"use client";

import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  /** Small second line under the label, e.g. a short hint. */
  hint?: string;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

/**
 * The console dropdown, built on Base UI Select.
 *
 * Base UI owns the hard parts: the ARIA wiring, type-ahead, arrow keys, focus
 * return on close and the collision-aware positioner. This file owns the look
 * only — a white sheet with a hairline edge and a navy check, so the control
 * matches the kiosk's paper.
 */
export default function Select({
  value,
  onChange,
  options,
  placeholder = "Select…",
  disabled = false,
  ariaLabel,
  className = "",
}: SelectProps) {
  const selected = options.find((option) => option.value === value) ?? null;

  return (
    <BaseSelect.Root
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
      disabled={disabled}
    >
      <BaseSelect.Trigger
        className={`ui-select-trigger ${className}`}
        aria-label={ariaLabel}
      >
        <span className={`ui-select-text${selected ? "" : " is-placeholder"}`}>
          {selected ? selected.label : placeholder}
        </span>
        <BaseSelect.Icon className="ui-select-icon">
          <ChevronDown className="h-4 w-4" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>

      <BaseSelect.Portal>
        <BaseSelect.Positioner
          className="ui-positioner"
          sideOffset={6}
          alignItemWithTrigger={false}
        >
          <BaseSelect.Popup className="ui-popup">
            <BaseSelect.List>
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className="ui-option"
                >
                  <span className="ui-option-copy">
                    <BaseSelect.ItemText className="ui-option-label">
                      {option.label}
                    </BaseSelect.ItemText>
                    {option.hint && <span className="ui-option-hint">{option.hint}</span>}
                  </span>
                  <BaseSelect.ItemIndicator className="ui-option-check">
                    <Check className="h-4 w-4" />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
