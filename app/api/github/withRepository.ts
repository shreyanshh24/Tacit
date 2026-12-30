import { getSession } from "@/lib/session";
import { repositoryForProject } from "@/lib/projectRepository";
import { validateRepository } from "@/lib/github";
import { inProject } from "@/lib/githubAccount";

export async function withRepository(read: (repo: string) => Promise<object>) {
  const { projectId } = await getSession();
  if (!projectId) return Response.json({ error: "Select a project." }, { status: 403 });
  try {
    const repo = await repositoryForProject(projectId);
    if (!repo) return Response.json({ error: "No repository assigned." }, { status: 404 });
    return await inProject(projectId, repo, async () => {
      await validateRepository(repo);
      return Response.json({projectId, repo, ...await read(repo)}, { headers: { "Cache-Control": "no-store" } });
    });
  } catch {
    return Response.json({ error: "Cannot access GitHub. Check the connection in Settings." }, { status: 403 });
  }
}
