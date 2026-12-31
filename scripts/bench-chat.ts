import {config} from "dotenv";
import {openSqliteFixture} from "../tests/sqliteFixture";
import {embed} from "../lib/embeddings";
import {memoryPrompt} from "../lib/prompts";
import {seedChat,verifyHits} from "./chatBenchmark";
import {latencyStats} from "./scrumBenchmark";

const question = "When are we currently planning to migrate the database to PostgreSQL and why?";
const notes = [
  "Original plan: migrate the SQLite database to PostgreSQL when we support multiple organizations in production.",
  "Revised plan: migrate the database to PostgreSQL with pgvector before private beta because SQLite cannot handle concurrent workloads. This replaces the original plan.",
  ...["Typography","Email templates","Calendar invites","Mobile icons","Office seating","Onboarding","Support hours","Keyboard shortcuts"]
    .flatMap(topic=>["review approved","follow-up assigned","draft circulated","feedback requested"].map(action=>topic+" — "+action+" by the design team.")),
];
const ms = () => performance.now();

async function main() {
  const live = process.argv.includes("--live");
  if (live) {
    config({path:".env.local",quiet:true});
    if(process.env.LLM_PROVIDER !== "gemini" || !process.env.GOOGLE_API_KEY) throw Error("Live mode requires Gemini configuration");
  }
  const start = ms();
  await embed(question);
  console.log("First MiniLM embedding ms", Math.round(ms()-start));
  const records = [];
  for(const text of notes) records.push({text,vector:await embed(text)});
  const {db,close}=openSqliteFixture();
  try {
    const {formatChunks, searchWithVector}=await import("../lib/retrieval");
    const {classify}=await import("../lib/chatRouter");
    const {streamText}=await import("../lib/llm");
    for(const count of [100,1000,10000]){
      seedChat(db,count,records);
      const search:number[]=[], local:number[]=[];
      let first=0, bytes=0;
      for(let i=0;i<=20;i++){
        const t=ms();
        if(await classify(question)!=="memory") throw Error("Unexpected route");
        const vector=await embed(question);
        const beforeSearch=ms();
        const hits=searchWithVector(vector,8,1);
        const elapsed=ms()-beforeSearch;
        const prompt=memoryPrompt(question,formatChunks(hits));
        const duration=ms()-t;
        verifyHits(hits);
        bytes=Buffer.byteLength(prompt);
        if(i===0) first=duration;
        else { search.push(elapsed); local.push(duration); }
        if(live && i===20){
          const sent=ms();
          let firstText:number|undefined, answer="";
          for await(const chunk of streamText(prompt,undefined,{timeoutMs:30000})){
            if(chunk) firstText ??= ms()-sent;
            answer+=chunk;
          }
          console.log({count,firstModelTextMs:firstText,modelMs:ms()-sent,totalMs:ms()-t,
            mentionsPrivateBeta:/before (the )?private beta/i.test(answer)});
        }
      }
      console.log(JSON.stringify({count,bytes,first,search:latencyStats(search),local:latencyStats(local)}));
    }
  } finally { close(); }
}
main().catch(e=>{console.error(e instanceof Error ? e.name+" "+e.message.slice(0,120) : "Benchmark failed");process.exitCode=1;});
