"use client";

import { Tabs as BaseTabs } from "@base-ui/react/tabs";

export interface SegmentedItem {
  value: string;
  label: string;
}

interface SegmentedProps {
  value: string;
  onValueChange: (value: string) => void;
  items: SegmentedItem[];
  ariaLabel?: string;
  className?: string;
}

/**
 * A short row of choices with one sliding navy plate. Base UI Tabs gives the
 * arrow-key and roving-focus behaviour; the indicator is one element that
 * moves, so the change reads as motion rather than two repaints.
 */
export default function Segmented({
  value,
  onValueChange,
  items,
  ariaLabel,
  className = "",
}: SegmentedProps) {
  return (
    <BaseTabs.Root
      value={value}
      onValueChange={(next) => onValueChange(String(next))}
      className={`ui-tabs ${className}`}
    >
      <BaseTabs.List className="ui-tabs-list" aria-label={ariaLabel}>
        {items.map((item) => (
          <BaseTabs.Tab
            key={item.value}
            value={item.value}
            className="ui-tab"
            style={item.value === value ? { color: "#ffffff" } : undefined}
          >
            {/* The label sits over the sliding plate, so it keeps its own layer. */}
            <span className="ui-tab-label">{item.label}</span>
          </BaseTabs.Tab>
        ))}
        <BaseTabs.Indicator className="ui-tabs-indicator" />
      </BaseTabs.List>
    </BaseTabs.Root>
  );
}
