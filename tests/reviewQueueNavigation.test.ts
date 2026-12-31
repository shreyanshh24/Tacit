import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("chat answers in either review tab use a browser link without the client router", async (t) => {
  t.mock.module("next/link", {
    defaultExport: ({ href, children }: { href: string; children: ReactNode }) =>
      createElement("a", { href, "data-client-router": "true" }, children),
  });
  const { default: ReviewQueue } = await import("../components/ReviewQueue");
  const answer = {
    id: 103, type: "answer" as const, title: "Saved conversation",
    href: "/?conversation=21&answer=103", flagCount: 1,
  };
  const decision = {
    id: 12, type: "decision" as const, title: "Saved decision",
    href: "/decisions?decision=12", flagCount: 1,
  };
  const reviewedAt = "2026-12-19T10:00:00.000Z";
  for (const activeTab of ["pending", "reviewed"] as const) {
    const markup = renderToStaticMarkup(createElement(ReviewQueue, {
      activeTab,
      onTabChange: () => {},
      items: [answer, decision],
      reviewedItems: [answer, decision].map((item) => ({ ...item, reviewedAt, reviewedBy: "Reviewer" })),
    }));
    const chatLink = markup.match(/<a\b[^>]*href="\/\?conversation=21&amp;answer=103"[^>]*>/)?.[0];
    const decisionLink = markup.match(/<a\b[^>]*href="\/decisions\?decision=12"[^>]*>/)?.[0];
    assert.ok(chatLink);
    assert.ok(decisionLink);
    assert.match(decisionLink, /data-client-router="true"/);
    assert.doesNotMatch(chatLink, /data-client-router/);
  }
});
