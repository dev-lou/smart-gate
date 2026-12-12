"use client";

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CornerDownLeft, Search } from "lucide-react";

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  hint?: string;
  icon?: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: PaletteCommand[];
}

/**
 * The console command palette. One field over every page and action: type a
 * few letters, press Enter. Base UI Dialog gives the focus trap, the Escape
 * key and the focus return; this file adds the filter and the arrow keys.
 */
export default function CommandPalette({ open, onOpenChange, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (command) =>
        command.label.toLowerCase().includes(q) || command.group.toLowerCase().includes(q),
    );
  }, [commands, query]);

  // Reset both the text and the highlight each time the palette opens.
  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function choose(index: number) {
    const command = filtered[index];
    if (!command) return;
    onOpenChange(false);
    command.run();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((prev) =>
        filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    }
  }

  // Group in the order the commands arrive, so the list reads like the rail.
  const groups = useMemo(() => {
    const map = new Map<string, { command: PaletteCommand; index: number }[]>();
    filtered.forEach((command, index) => {
      const bucket = map.get(command.group) ?? [];
      bucket.push({ command, index });
      map.set(command.group, bucket);
    });
    return [...map.entries()];
  }, [filtered]);

  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="ui-backdrop" />
        <BaseDialog.Popup className="palette">
          <div className="palette-head">
            <Search className="h-4 w-4 shrink-0 text-slate-400" />
            <input
              className="palette-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Jump to a page or run an action…"
              aria-label="Command palette"
              autoFocus
            />
            <span className="kbd">ESC</span>
          </div>

          <div className="palette-list" ref={listRef}>
            {filtered.length === 0 && <p className="palette-empty">Nothing matches that.</p>}
            {groups.map(([group, entries]) => (
              <div key={group}>
                <p className="palette-group">{group}</p>
                {entries.map(({ command, index }) => (
                  <button
                    key={command.id}
                    type="button"
                    className="palette-item"
                    data-index={index}
                    data-active={index === active}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(index)}
                  >
                    <span className="text-slate-500">{command.icon ?? <ArrowRight className="h-4 w-4" />}</span>
                    <span>{command.label}</span>
                    {command.hint && <small>{command.hint}</small>}
                  </button>
                ))}
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 border-t border-[#eef2f9] px-4 py-2.5 text-[10.5px] font-medium text-slate-400">
            <CornerDownLeft className="h-3 w-3" />
            to run
            <span className="mx-1 text-slate-300">·</span>
            <span className="kbd">↑</span>
            <span className="kbd">↓</span>
            to move
          </div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
