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
      <div role="group" aria-label="Review status" className="mb-4 flex gap-1 rounded-lg border border-white/10 p-1 sm:w-fit">
        {tabs.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={activeTab === value}
            onClick={() => onTabChange(value)}
            className="rounded-md px-3 py-2 text-sm font-medium text-neutral-300 hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-amber-300 aria-pressed:bg-amber-400/10 aria-pressed:text-amber-200"
          >
            {label}
          </button>
        ))}
      </div>
      {visibleItems.length === 0 ? (
        <p className="rounded-xl border border-white/10 bg-white/[0.02] px-5 py-5 text-sm text-neutral-300">
          {activeTab === "reviewed"
            ? "No reviewed records in this project."
            : "No records need review in this project."}
        </p>
      ) : (
        <ul aria-label={activeTab === "reviewed" ? "Reviewed records" : "Records needing review"}
          className="divide-y divide-white/10 rounded-xl border border-white/10 bg-white/[0.02]">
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
                  className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 px-4 py-4 transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-amber-300 sm:px-5"
                >
                  <div className="min-w-0">
                    <p className="text-xs text-neutral-400">{type === "decision" ? "Decision" : `Chat answer #${id}`}</p>
                    <p className="mt-1 break-words text-sm font-medium text-white">{title}</p>
                  </div>
                  {isReviewed(item) ? <ReviewDetails item={item} /> : (
                    <span className="text-xs font-medium text-amber-300">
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
                    className="m-3 shrink-0 rounded-md border border-white/15 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-50"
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
    <div className="text-xs leading-relaxed text-neutral-400">
      <p className="font-medium text-neutral-200">
        {item.reviewedBy ? `Reviewed by ${item.reviewedBy}` : "Reviewer unavailable"}
      </p>
      <time dateTime={item.reviewedAt}>{item.reviewedAt.slice(0, 16).replace("T", " ")} UTC</time>
    </div>
  );
}
