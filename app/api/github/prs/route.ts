import { withRepository } from "../withRepository";
import { listOpenPRs } from "@/lib/github";

export async function GET() {
  return withRepository(async repo => ({ prs: await listOpenPRs(repo) }));
}
