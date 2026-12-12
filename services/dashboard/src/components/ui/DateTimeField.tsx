"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];

/** Minutes offered in the picker. A pass never needs a finer time than this. */
const MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** A local Date → "YYYY-MM-DDTHH:mm", the value every form keeps. */
export function toFieldValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function readValue(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatValue(date: Date): string {
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

interface DateTimeFieldProps {
  /** "YYYY-MM-DDTHH:mm" in local time, or "". */
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
}

/**
 * One date and time field for the whole system.
 *
 * The panel opens inside the form, under the field, so it never floats over the
 * dialog or off the page. Base UI opens and closes it. This file draws it: a
 * month of days on the left, two short scroll columns for hour and minute on
 * the right, and one navy plate on the chosen values.
 */
export default function DateTimeField({
  value,
  onChange,
  ariaLabel = "Date and time",
  placeholder = "Pick a date and time",
  className = "",
}: DateTimeFieldProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Date>(() => readValue(value) ?? new Date());
  const [view, setView] = useState<Date>(() => readValue(value) ?? new Date());
  const hourRef = useRef<HTMLDivElement>(null);
  const minuteRef = useRef<HTMLDivElement>(null);

  const chosen = readValue(value);

  // Open on the value already in the field, so the eye starts where it is.
  useEffect(() => {
    if (!open) return;
    // An empty field starts one day out: a pass that ends "now" is no pass.
    const next = readValue(value) ?? new Date(Date.now() + 24 * 60 * 60 * 1000);
    // Land on a five-minute mark, so a cell in the column is always lit.
    next.setMinutes(Math.min(55, Math.round(next.getMinutes() / 5) * 5), 0, 0);
    setDraft(next);
    setView(next);
  }, [open, value]);

  // Bring the chosen hour and minute into the middle of their columns.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      hourRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({
        block: "center",
      });
      minuteRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({
        block: "center",
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const days = useMemo<(Date | null)[]>(() => {
    const first = new Date(view.getFullYear(), view.getMonth(), 1);
    const total = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
    const blanks: (Date | null)[] = Array.from({ length: first.getDay() }, () => null);
    const rest: (Date | null)[] = Array.from(
      { length: total },
      (_, index) => new Date(view.getFullYear(), view.getMonth(), index + 1),
    );
    return [...blanks, ...rest];
  }, [view]);

  const meridiem = draft.getHours() >= 12 ? "PM" : "AM";
  const hour12 = draft.getHours() % 12 || 12;

  const setHour = (next: number) => {
    const date = new Date(draft);
    date.setHours((next % 12) + (date.getHours() >= 12 ? 12 : 0));
    setDraft(date);
  };

  const setMinute = (next: number) => {
    const date = new Date(draft);
    date.setMinutes(next);
    setDraft(date);
  };

  const setMeridiem = (next: "AM" | "PM") => {
    const date = new Date(draft);
    const h12 = date.getHours() % 12 || 12;
    date.setHours(next === "PM" ? (h12 % 12) + 12 : h12 % 12);
    setDraft(date);
  };

  const pickDay = (day: Date) => {
    const date = new Date(day);
    date.setHours(draft.getHours(), draft.getMinutes(), 0, 0);
    setDraft(date);
  };

  const commit = () => {
    onChange(toFieldValue(draft));
    setOpen(false);
  };

  const today = new Date();

  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className={`dt-field ${className}`.trim()}>
      <Collapsible.Trigger className="dt-trigger" aria-label={ariaLabel}>
        <CalendarDays className="dt-icon" />
        <span className={chosen ? "dt-value" : "dt-value is-empty"}>
          {chosen ? formatValue(chosen) : placeholder}
        </span>
        <ChevronDown className="dt-chev" />
      </Collapsible.Trigger>

      <Collapsible.Panel className="dt-panel" keepMounted>
        <div className="dt-panel-inner">
          <div className="dt-cal">
            <div className="dt-head">
              <button
                type="button"
                className="dt-nav"
                aria-label="Previous month"
                onClick={() => setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <p className="dt-month" aria-live="polite">
                {MONTHS[view.getMonth()]} {view.getFullYear()}
              </p>
              <button
                type="button"
                className="dt-nav"
                aria-label="Next month"
                onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="dt-week" aria-hidden="true">
              {WEEKDAYS.map((day, index) => (
                <span key={`${day}-${index}`}>{day}</span>
              ))}
            </div>

            <div className="dt-grid">
              {days.map((day, index) =>
                day ? (
                  <button
                    key={day.toISOString()}
                    type="button"
                    className="dt-day"
                    data-today={sameDay(day, today) ? "" : undefined}
                    data-past={
                      day < new Date(today.getFullYear(), today.getMonth(), today.getDate())
                        ? ""
                        : undefined
                    }
                    aria-pressed={sameDay(day, draft)}
                    aria-label={day.toLocaleDateString("en-US", {
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                      year: "numeric",
                    })}
                    onClick={() => pickDay(day)}
                  >
                    {day.getDate()}
                  </button>
                ) : (
                  <span key={`blank-${index}`} className="dt-blank" />
                ),
              )}
            </div>
          </div>

          <div className="dt-side">
            <div className="dt-time">
              <span className="dt-time-label">Time</span>
              <div className="dt-meridiem" role="group" aria-label="Morning or afternoon">
                {(["AM", "PM"] as const).map((part) => (
                  <button
                    key={part}
                    type="button"
                    className="dt-meridiem-btn"
                    aria-pressed={meridiem === part}
                    onClick={() => setMeridiem(part)}
                  >
                    {part}
                  </button>
                ))}
              </div>
            </div>

            <div className="dt-columns">
              <div className="dt-col" ref={hourRef} aria-label="Hour">
                {Array.from({ length: 12 }, (_, index) => index + 1).map((hour) => (
                  <button
                    key={hour}
                    type="button"
                    className="dt-cell"
                    aria-pressed={hour12 === hour}
                    onClick={() => setHour(hour)}
                  >
                    {hour}
                  </button>
                ))}
              </div>
              <span className="dt-colon" aria-hidden="true">
                :
              </span>
              <div className="dt-col" ref={minuteRef} aria-label="Minute">
                {MINUTES.map((minute) => (
                  <button
                    key={minute}
                    type="button"
                    className="dt-cell"
                    aria-pressed={draft.getMinutes() === minute}
                    onClick={() => setMinute(minute)}
                  >
                    {pad(minute)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="dt-foot">
          <button
            type="button"
            className="ui-btn is-ghost is-sm"
            onClick={() => {
              const now = new Date();
              setDraft(now);
              setView(now);
            }}
          >
            Now
          </button>
          <div className="ml-auto flex gap-2">
            <button
              type="button"
              className="ui-btn is-secondary is-sm"
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button type="button" className="ui-btn is-primary is-sm" onClick={commit}>
              Set time
            </button>
          </div>
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
