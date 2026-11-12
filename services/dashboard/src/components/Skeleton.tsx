/**
 * Loading placeholders.
 *
 * A spinner tells the operator "wait" and nothing else; a skeleton keeps the
 * page's real shape, so the layout does not jump when the data lands and the
 * eye already knows where to look.
 */

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden="true" />;
}

const WIDTHS = ["w-28", "w-32", "w-20", "w-16", "w-24", "w-14", "w-24", "w-20"] as const;

/** Table body placeholder, sized to the real column count. */
export function TableSkeleton({ rows = 6, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="p-4 sm:p-6" role="status" aria-label="Loading">
      <div className="flex items-center gap-4 border-b border-surface-100 pb-3">
        {Array.from({ length: cols }).map((_, c) => (
          <Skeleton key={c} className={`h-3 ${WIDTHS[c % WIDTHS.length]} rounded-full`} />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div
          key={r}
          className="flex items-center gap-4 border-b border-surface-100 py-4 last:border-0"
        >
          <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
          {Array.from({ length: Math.max(cols - 1, 1) }).map((_, c) => (
            <Skeleton key={c} className={`h-3.5 ${WIDTHS[(c + r) % WIDTHS.length]} rounded-full`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Stacked record cards, for lists that render as cards rather than rows. */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3 p-4 sm:p-6" role="status" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-2xl border border-surface-200 p-4">
          <Skeleton className="h-11 w-11 shrink-0 rounded-2xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-6 w-20 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** Settings-style sections: a titled header bar and a two-column field grid. */
export function FormSkeleton({ sections = 3 }: { sections?: number }) {
  return (
    <div className="space-y-8" role="status" aria-label="Loading settings">
      {Array.from({ length: sections }).map((_, s) => (
        <section key={s} className="overflow-hidden rounded-2xl border border-surface-200 bg-white">
          <div className="flex items-center gap-2.5 border-b border-surface-100 bg-surface-50/50 px-6 py-4">
            <Skeleton className="h-4 w-4 rounded" />
            <Skeleton className="h-3.5 w-32" />
          </div>
          <div className="grid grid-cols-1 gap-5 p-6 lg:grid-cols-2">
            {Array.from({ length: 4 }).map((_, f) => (
              <div key={f} className="space-y-2">
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-10 w-full rounded-xl" />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
