import { POST as extractProjectDecisions } from "../decisions/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST() {
  return extractProjectDecisions();
}
