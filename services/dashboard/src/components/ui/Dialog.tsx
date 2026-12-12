"use client";

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  kicker?: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
}

/**
 * The console dialog. Base UI traps focus, locks the page behind it, closes on
 * Escape and on a click outside, and returns focus to the control that opened
 * it. This file adds the paper, the serif title and the enter motion.
 */
export default function Dialog({
  open,
  onOpenChange,
  title,
  kicker,
  description,
  children,
  footer,
  size = "md",
}: DialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="ui-backdrop" />
        <BaseDialog.Popup className={`ui-dialog is-${size}`}>
          <header className="ui-dialog-head">
            <div className="ui-dialog-heading">
              {kicker && <p className="ui-dialog-kicker">{kicker}</p>}
              <BaseDialog.Title className="ui-dialog-title">{title}</BaseDialog.Title>
              {description && (
                <BaseDialog.Description className="ui-dialog-desc">
                  {description}
                </BaseDialog.Description>
              )}
            </div>
            <BaseDialog.Close className="ui-close" aria-label="Close">
              <X className="h-4 w-4" />
            </BaseDialog.Close>
          </header>

          <div className="ui-dialog-body">{children}</div>

          {footer && <footer className="ui-dialog-foot">{footer}</footer>}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
