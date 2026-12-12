"use client";

import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ReactNode } from "react";

export interface MenuAction {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

interface ActionMenuProps {
  /** The control that opens the list. */
  trigger: ReactNode;
  triggerClassName?: string;
  triggerLabel?: string;
  items: MenuAction[];
  align?: "start" | "center" | "end";
}

/**
 * Row actions on Base UI Menu: one button, one short list. Arrow keys, Home,
 * End and Escape work, and the list flips when it would run off the edge.
 */
export default function ActionMenu({
  trigger,
  triggerClassName = "ui-menu-trigger",
  triggerLabel,
  items,
  align = "end",
}: ActionMenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger className={triggerClassName} aria-label={triggerLabel}>
        {trigger}
      </BaseMenu.Trigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="ui-positioner" sideOffset={6} align={align}>
          <BaseMenu.Popup className="ui-popup ui-menu">
            {items.map((item) => (
              <BaseMenu.Item
                key={item.label}
                disabled={item.disabled}
                onClick={item.onSelect}
                className={`ui-menu-item${item.danger ? " is-danger" : ""}`}
              >
                {item.icon}
                <span>{item.label}</span>
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}
