import {decisionDb,databaseError} from "@/lib/workspaceDb";
import {requireProjectId} from "@/lib/projectScope";
import { getSession } from "@/lib/session";
import { NextResponse } from "next/server";
import {VerificationError} from "@/lib/database";
import { generateJSON, friendlyError } from "@/lib/llm";
import { assumptionsPrompt } from "@/lib/prompts";
import { logActivity } from "@/lib/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

interface Assumption {
  text: string;
  why_load_bearing: string;
  risk: "high" | "medium" | "low";
  stated_or_implicit: "stated" | "implicit";
}

const riskRank: Record<string, number> = { high: 0, medium: 1, low: 2 };

export async function POST(req: Request) {
  const { projectId } = await getSession();
  if (!projectId) return NextResponse.json({ error: "Select a project." }, { status: 401 });
  try {
    const { title, plan } = await req.json();
    if (!plan || typeof plan !== "string") {
      return NextResponse.json({ error: "Missing plan" }, { status: 400 });
    }

    const savePlan = await decisionDb().plan(requireProjectId(projectId), title ?? "Untitled plan", plan);

    const result = await generateJSON(assumptionsPrompt(plan));
    const assumptions: Assumption[] = Array.isArray(result?.assumptions)
      ? result.assumptions
      : [];

    const planId = await savePlan(assumptions);
    assumptions.sort(
      (a, b) => (riskRank[a.risk] ?? 1) - (riskRank[b.risk] ?? 1)
    );

    await logActivity({
      type: "assumptions",
      title: title?.trim() || "Untitled plan",
      detail: `${assumptions.length} assumptions surfaced`,
    });

    return NextResponse.json({ ok: true, plan_id: planId, assumptions });
  } catch (e) {
    if(e instanceof VerificationError) return databaseError(e);
    console.error(e);
    return NextResponse.json({ error: friendlyError(e) }, { status: 500 });
  }
}
