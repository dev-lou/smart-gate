"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: "sm" | "md";
  icon?: ReactNode;
  /** Icon sits after the label instead of before it. */
  iconRight?: boolean;
  block?: boolean;
}

/**
 * One button for the console. The press state is a 1px drop and a 0.5% shrink,
 * so a click feels like a key going down, not a colour swap.
 */
export default function Button({
  variant = "secondary",
  size = "md",
  icon,
  iconRight = false,
  block = false,
  className = "",
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`ui-btn is-${variant} is-${size}${block ? " is-block" : ""} ${className}`}
      {...rest}
    >
      {icon && !iconRight && <span className="ui-btn-icon">{icon}</span>}
      {children}
      {icon && iconRight && <span className="ui-btn-icon">{icon}</span>}
    </button>
  );
}
