import { NextResponse } from "next/server";
import {operationsDb} from "@/lib/workspaceDb";
import { embed, encodeEmbedding } from "@/lib/embeddings";
import { checkJiraIssueVisibility, fetchJiraIssues } from "@/lib/jira";
import { openToken } from "@/lib/secretBox";
import { getSession } from "@/lib/session";
import { logActivity } from "@/lib/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    const { projectKey, confirmedDeletedIssueKeys } = await req.json();
    if (typeof projectKey !== "string" || !projectKey.trim()) {
      return NextResponse.json({ error: "Missing projectKey" }, { status: 400 });
    }
    const upperKey = projectKey.trim().toUpperCase();
    const requested: unknown = confirmedDeletedIssueKeys === undefined ? [] : confirmedDeletedIssueKeys;
    if (!Array.isArray(requested) || !requested.every((key) => typeof key === "string")) {
      return NextResponse.json({ error: "Confirmed deleted tickets must be a list of Jira issue keys." }, { status: 400 });
    }
    const confirmed = [...new Set(requested.map((key: string) => key.trim().toUpperCase()))];
    if (confirmed.some((key) => !key.startsWith(`${upperKey}-`) || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key))) {
      return NextResponse.json({ error: "Confirmed deleted tickets must belong to the Jira project being imported." }, { status: 400 });
    }

    const db=operationsDb();
    const session = await getSession();
    if (session.projectId === null) {
      return NextResponse.json({ error: "No active project." }, { status: 400 });
    }

    const project=await db.jira(session.projectId);
    if (!project || !session.memberId || project.team_id!==session.teamId || project.owner_member_id !== session.memberId) {
      return NextResponse.json(
        { error: "Only the project owner can connect Jira for this project." },
        { status: 403 }
      );
    }

    const conn = {
      baseUrl: project.jira_base_url ?? undefined,
      email: project.jira_email ?? undefined,
      token: openToken(project.id, project.jira_token) ?? undefined,
    };
    if (confirmed.length && !(conn.baseUrl && conn.email && conn.token)) {
      return NextResponse.json({ error: "Connect Jira for this project before confirming ticket deletions." }, { status: 400 });
    }
    // Snapshot the rows before Jira calls so this request never removes a newly imported version.
    const candidates=await db.jiraSnapshot(project.id,confirmed);
    const issues = await fetchJiraIssues(projectKey, conn);
    const seen = new Set(issues.map((issue) => issue.source_id));
    for (const key of confirmed) {
      const visibility = seen.has(key) ? "visible" : await checkJiraIssueVisibility(key, conn);
      if (visibility === "visible") {
        return NextResponse.json({ error: `${key} is still visible in Jira. No deletions were applied.` }, { status: 409 });
      }
      if (visibility === "unverified") {
        return NextResponse.json({ error: `Could not check ${key} in Jira. No deletions were applied.` }, { status: 502 });
      }
    }
    const embeddings: Buffer[] = [];
    for (const doc of issues) {
      embeddings.push(encodeEmbedding(await embed(`${doc.title}\n${doc.content}`)));
    }
    const inserted = issues.length;

    const retired=await db.publishJira(project,session.memberId,upperKey,issues,embeddings,confirmed,candidates);
    if (retired === null) {
      return NextResponse.json({ error: "Project or Jira connection changed. Import again." }, { status: 409 });
    }

    await logActivity({
      type: "jira_import",
      title: `Imported ${inserted} issue${inserted === 1 ? "" : "s"} from Jira (${upperKey})`,
      detail: `Live connector · project ${upperKey}`,
      ref: upperKey,
    });

    return NextResponse.json({
      success: true,
      documentsInserted: inserted,
      documentsRetired: retired,
      projectKey: upperKey,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: String((e as Error).message ?? e) }, { status: 500 });
  }
}
