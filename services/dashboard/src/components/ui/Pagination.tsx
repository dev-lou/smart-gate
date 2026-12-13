"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

interface PaginationProps {
  /** 1-based page number. */
  page: number;
  pageCount: number;
  /** Rows in the whole filtered set, not only this page. */
  total: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  /** What is being counted, e.g. "logs". Keeps the label readable. */
  noun?: string;
  className?: string;
}

/**
 * The page numbers to show: the first, the last, and a window round the
 * current one, with a gap where the numbers jump. Eight buttons is the most a
 * table footer can hold before it wraps on a tablet.
 */
function pageWindow(page: number, pageCount: number): (number | "gap")[] {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  const wanted = new Set<number>([1, pageCount, page - 1, page, page + 1]);
  const numbers = [...wanted].filter((value) => value >= 1 && value <= pageCount).sort((a, b) => a - b);
  const result: (number | "gap")[] = [];
  numbers.forEach((value, index) => {
    if (index > 0 && value - (numbers[index - 1] as number) > 1) result.push("gap");
    result.push(value);
  });
  return result;
}

/**
 * The table footer: how much is shown, and the pages beside it. A page is a
 * real button, so the arrow keys and the screen reader both work.
 */
export default function Pagination({
  page,
  pageCount,
  total,
  pageSize,
  onPageChange,
  noun = "rows",
  className = "",
}: PaginationProps) {
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  const arrow =
    "grid h-8 w-8 place-items-center rounded-lg border border-[#e3eaf5] bg-white text-slate-500 transition-colors hover:bg-[#f4f8fe] hover:text-[#0b2a5b] disabled:opacity-40 disabled:hover:bg-white disabled:cursor-not-allowed cursor-pointer";

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 border-t border-[#eef2f9] px-4 py-3 sm:px-5 ${className}`}
    >
      <p className="text-[12px] font-medium text-slate-500">
        Showing{" "}
        <span className="font-bold tabular-nums text-slate-800">
          {first}–{last}
        </span>{" "}
        of <span className="font-bold tabular-nums text-slate-800">{total}</span> {noun}
      </p>

      <nav className="flex items-center gap-1" aria-label="Pagination">
        <button
          type="button"
          className={arrow}
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        {pageWindow(page, pageCount).map((value, index) =>
          value === "gap" ? (
            <span
              key={`gap-${index}`}
              className="grid h-8 w-6 place-items-center text-[12px] font-bold text-slate-400"
              aria-hidden="true"
            >
              …
            </span>
          ) : (
            <button
              key={value}
              type="button"
              onClick={() => onPageChange(value)}
              aria-current={value === page ? "page" : undefined}
              aria-label={`Page ${value}`}
              className={`h-8 min-w-8 cursor-pointer rounded-lg px-2 text-[12px] font-bold tabular-nums transition-colors ${
                value === page
                  ? "bg-[#0b2a5b] text-white"
                  : "border border-[#e3eaf5] bg-white text-slate-600 hover:bg-[#f4f8fe] hover:text-[#0b2a5b]"
              }`}
            >
              {value}
            </button>
          ),
        )}

        <button
          type="button"
          className={arrow}
          onClick={() => onPageChange(page + 1)}
          disabled={page >= pageCount}
          aria-label="Next page"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </nav>
    </div>
  );
}
