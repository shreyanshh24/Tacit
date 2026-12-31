import { withRepository } from "../withRepository";
import { listBranches } from "@/lib/github";

export async function GET() {
  return withRepository(async repo => ({ branches: await listBranches(repo) }));
}
