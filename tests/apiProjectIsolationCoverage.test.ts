import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync } from "node:fs";
import path from "node:path";

// Every dynamic ([id]) API route takes an object id from the URL and so can
// read across tenants if it forgets to scope. This test enumerates them from
// the filesystem and fails when a dynamic route is not classified below — so a
// newly added route cannot silently ship without an isolation decision. Each
// entry records WHERE its cross-tenant behaviour is proven (or why it is safe).
const REVIEWED: Record<string, string> = {
  "activities/[id]/comments": "access gated by canAccessActivity(id)",
  "activities/[id]/tags": "access gated by canAccessActivity(id)",
  "agents/[id]": "projectIsolation.test.ts: agent detail/deletion reject a sibling project",
  "agents/[id]/memory": "projectIsolation.test.ts: scrum memory preview rejects sibling/foreign",
  "agents/[id]/run": "projectIsolation.test.ts: manual run rejects a sibling project",
  "agents/[id]/runs": "projectIsolation.test.ts: run history rejects a sibling project",
  "agents/[id]/runs/[runId]": "projectIsolation.test.ts: run polling requires active project + agent",
  "agents/[id]/runs/[runId]/post": "hosted.test.ts: posting rejects a sibling project and posts once",
  "agents/[id]/scan": "projectIsolation.test.ts: transcript scan rejects a sibling project",
  "conversations/[id]": "projectIsolation.test.ts: conversation detail hides sibling messages",
  "decisions/[id]/sources": "projectIsolation.test.ts: decision sources are project-scoped",
  "projects/[id]": "projectIsolation.test.ts: cannot delete another team's project",
  "teams/[id]": "team-admin gated (member.team_id === id && role Admin)",
  "teams/[id]/members": "team-scoped (session.teamId === id; POST demo-only)",
  "teams/[id]/members/[memberId]": "demo-only, team-admin gated",
};

function dynamicRoutes(apiDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), childRel);
      else if (entry.name === "route.ts" && rel.includes("[")) found.push(rel);
    }
  };
  walk(apiDir, "");
  return found.sort();
}

test("every dynamic API route is classified for tenant isolation", () => {
  const apiDir = path.join(__dirname, "..", "app", "api");
  const routes = dynamicRoutes(apiDir);
  assert.ok(routes.length >= 14, `expected to find the dynamic routes, got ${routes.length}`);

  const unclassified = routes.filter((r) => !(r in REVIEWED));
  assert.deepEqual(
    unclassified,
    [],
    `New dynamic API route(s) must be added to REVIEWED in this test AND given an ` +
      `isolation test (sibling/foreign project -> 404/empty): ${unclassified.join(", ")}`
  );

  const stale = Object.keys(REVIEWED).filter((r) => !routes.includes(r));
  assert.deepEqual(stale, [], `REVIEWED lists routes that no longer exist: ${stale.join(", ")}`);
});
