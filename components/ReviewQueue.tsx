import Link from "next/link";
import type { NeedsReviewItem, ProjectReviewLists, ReviewedItem } from "@/lib/needsReview";

export type ReviewTab = "pending" | "reviewed";

const tabs = [
  { value: "pending", label: "Needs Review" },
  { value: "reviewed", label: "Reviewed" },
] as const;

function isReviewed(item: NeedsReviewItem): item is ReviewedItem {
  return "reviewedAt" in item;
}

export default function ReviewQueue({
  activeTab, onTabChange, items, reviewedItems, onUndo, undoInProgress,
}: ProjectReviewLists & {
  activeTab: ReviewTab;
  onTabChange: (tab: ReviewTab) => void;
  onUndo?: (item: ReviewedItem) => void;
  undoInProgress?: string | null;
}) {
  const visibleItems = activeTab === "reviewed" ? reviewedItems : items;
  return (
    <>
      <div role="group" aria-label="Review status" className="mb-4 flex gap-1 rounded-lg border border-line-strong p-1 sm:w-fit">
        {tabs.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={activeTab === value}
            onClick={() => onTabChange(value)}
            className="rounded-md px-3 py-2 text-sm font-medium text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent aria-pressed:bg-accent-soft aria-pressed:text-accent"
          >
            {label}
          </button>
        ))}
      </div>
      {visibleItems.length === 0 ? (
        <p className="rounded-xl border border-line-strong bg-surface px-5 py-5 text-sm text-ink">
          {activeTab === "reviewed"
            ? "No reviewed records in this project."
            : "No records need review in this project."}
        </p>
      ) : (
        <ul aria-label={activeTab === "reviewed" ? "Reviewed records" : "Records needing review"}
          className="divide-y divide-line-strong rounded-xl border border-line-strong bg-surface">
          {visibleItems.map((item) => {
            const { type, id, title, href, flagCount } = item;
            // Let Chat load the exact conversation and answer from a fresh URL.
            // A cold client-side transition from this list can stall before Chat mounts.
            const RecordLink = type === "answer" ? "a" : Link;
            const navigation = type === "answer" ? {} : { prefetch: false, scroll: false };
            return (
              <li key={`${type}:${id}`} className="flex flex-wrap items-center">
                <RecordLink
                  href={href}
                  {...navigation}
                  className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 px-4 py-4 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-5"
                >
                  <div className="min-w-0">
                    <p className="text-xs text-ink">{type === "decision" ? "Decision" : `Chat answer #${id}`}</p>
                    <p className="mt-1 break-words text-sm font-medium text-foreground">{title}</p>
                  </div>
                  {isReviewed(item) ? <ReviewDetails item={item} /> : (
                    <span className="text-xs font-medium text-accent">
                      {flagCount} {flagCount === 1 ? "source flag" : "source flags"}
                    </span>
                  )}
                </RecordLink>
                {isReviewed(item) && item.undoToken && onUndo && (
                  <button
                    type="button"
                    aria-label={`Undo Review for ${type === "decision" ? title : `chat answer #${id}`}`}
                    disabled={!!undoInProgress}
                    onClick={() => onUndo(item)}
                    className="m-3 shrink-0 rounded-md border border-line-strong px-3 py-2 text-xs font-medium text-foreground hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
                  >
                    {undoInProgress === item.undoToken ? "Undoing…" : "Undo Review"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function ReviewDetails({ item }: { item: ReviewedItem }) {
  return (
    <div className="text-xs leading-relaxed text-ink">
      <p className="font-medium text-foreground">
        {item.reviewedBy ? `Reviewed by ${item.reviewedBy}` : "Reviewer unavailable"}
      </p>
      <time dateTime={item.reviewedAt}>{item.reviewedAt.slice(0, 16).replace("T", " ")} UTC</time>
    </div>
  );
}
