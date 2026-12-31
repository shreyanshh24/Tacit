"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import StoneSlot from "@/components/StoneSlot";
import ReviewQueue, { type ReviewTab } from "@/components/ReviewQueue";
import type { ProjectReviewLists, ReviewedItem } from "@/lib/needsReview";

export default function NeedsReviewPage() {
  const { project } = useSession();
  if (!project) return null;
  return <ProjectReviewList key={project.id} projectId={project.id} projectName={project.name} />;
}

function ProjectReviewList({ projectId, projectName }: { projectId: number; projectName: string }) {
  const [lists, setLists] = useState<ProjectReviewLists | null>(null);
  const [activeTab, setActiveTab] = useState<ReviewTab>("pending");
  const [error, setError] = useState<string | null>(null);
  const [undoInProgress, setUndoInProgress] = useState<string | null>(null);
  const [undoFeedback, setUndoFeedback] = useState<{ text: string; failed?: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/source-reviews", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Could not load the review list.");
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (data.projectId !== projectId) {
          setError("The selected project changed. Reopen Needs Review.");
          return;
        }
        setLists({ items: data.items, reviewedItems: data.reviewedItems });
      } catch {
        if (!controller.signal.aborted) setError("Could not load the review list. Reload to try again.");
      }
    }
    void load();
    return () => controller.abort();
  }, [projectId]);

  async function undoReview({ type, id, undoToken }: ReviewedItem) {
    if (!undoToken || undoInProgress) return;
    setUndoInProgress(undoToken);
    setUndoFeedback(null);
    try {
      const response = await fetch("/api/source-reviews", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, id, undoToken }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not undo the review.");
      if (data.projectId !== projectId) throw new Error("The selected project changed. Reopen Needs Review.");
      const updated: ProjectReviewLists = { items: data.items, reviewedItems: data.reviewedItems };
      setLists(updated);
      const isPending = updated.items.some((item) => item.id === id && item.type === type);
      setUndoFeedback({ text: isPending ? "Moved back to Needs Review." : "Review undone." });
    } catch (e) {
      setUndoFeedback({ text: e instanceof Error ? e.message : "Could not undo the review.", failed: true });
    } finally {
      setUndoInProgress(null);
    }
  }

  return (
    <section className="page">
      <StoneSlot className="stone-review" />
      <header className="mb-8">
        <h1 className="archive-heading">Needs Review</h1>
        <p className="page-lede">
          Review flagged decisions and chat answers in {projectName}.
        </p>
      </header>

      {undoFeedback && (
        <p role={undoFeedback.failed ? "alert" : "status"}
          className={`mb-4 text-sm ${undoFeedback.failed ? "text-danger" : "text-ink"}`}>
          {undoFeedback.text}
        </p>
      )}
      {error ? (
        <p role="alert" className="rounded-full border border-danger/35 px-4 py-3 text-sm text-danger">{error}</p>
      ) : lists === null ? (
        <p role="status" className="text-sm text-ink">Loading records…</p>
      ) : (
        <ReviewQueue
          activeTab={activeTab}
          onTabChange={setActiveTab}
          onUndo={undoReview}
          undoInProgress={undoInProgress}
          {...lists}
        />
      )}
    </section>
  );
}
