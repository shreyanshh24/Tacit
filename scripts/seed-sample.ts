import {pathToFileURL} from "node:url";
import {hosted} from "../lib/hosted";
import {runExtractForProject,runIngest} from "../lib/ingest";
import {requireProjectId} from "../lib/projectScope";
import {SAMPLE_DECISIONS,SAMPLE_NAME,sampleReviews} from "../lib/sampleProject";
import {accessDb,decisionDb} from "../lib/workspaceDb";

/** Makes the shared sample once. If it stops half way, the next build finishes it. */
export async function seedSample(){
  const {project,ready}=await accessDb().prepareSample(SAMPLE_NAME);
  if(ready) return "unchanged";
  const id=requireProjectId(project);
  await runIngest(id);
  const result=await runExtractForProject(id,async doc=>{
    const found=SAMPLE_DECISIONS[doc.source_id ?? ""];
    return found?{has_decision:true,...found}:{has_decision:false};
  });
  if(result.failed) throw Error("Some sample decisions could not be saved");
  const ids:Record<string,number>={};
  for(const row of await decisionDb().list(id)) for(const [source,d] of Object.entries(SAMPLE_DECISIONS)) if(d.title===row.title) ids[source]=row.id;
  if(Object.keys(ids).length!==Object.keys(SAMPLE_DECISIONS).length) throw Error("Some sample decisions are missing");
  await accessDb().finishSample(id,sampleReviews(ids));
  return "created";
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!hosted()) throw Error("Set TACIT_DB_MODE=hosted first");
  // The site works without the sample, so a problem here never blocks a release.
  seedSample().then(state=>console.log("Sample project:",state))
    .catch(e=>console.warn("Sample project skipped. The next deploy tries again.",(e as Error).message))
    .finally(()=>process.exit(0));
}
