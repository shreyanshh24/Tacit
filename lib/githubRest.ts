// The few gh commands Tacit uses, answered by GitHub's web API. A hosted server
// has no gh program. Unknown commands are refused rather than guessed.

const API="https://api.github.com/";
type Options={token:string;input?:string;timeoutMs?:number};

export async function githubRest(args:string[],{token,input,timeoutMs=60_000}:Options):Promise<string>{
  const signal=AbortSignal.timeout(timeoutMs);
  async function call(path:string,accept="application/vnd.github+json",init:RequestInit={}){
    const response=await fetch(API+path,{...init,cache:"no-store",redirect:"error",signal,
      headers:{Authorization:"Bearer "+token,Accept:accept,"X-GitHub-Api-Version":"2022-11-28",...init.headers}});
    if(!response.ok) throw Error("GitHub request failed. Check repository access.");
    return response.text();
  }
  async function list(path:string){
    const rows=[];
    for(let page=1;page<=20;page++){
      const batch=JSON.parse(await call(path+(path.includes("?")?"&":"?")+"per_page=100&page="+page));
      if(!Array.isArray(batch)) throw Error("Invalid GitHub response");
      rows.push(...batch);
      if(batch.length<100) return rows;
    }
    throw Error("GitHub listing too large");
  }
  const flag=(name:string)=>args[args.indexOf(name)+1];
  const [area,action]=args;
  if(area==="api"){
    const path=args.find(a=>a.startsWith("repos/"));
    if(!path) throw Error("Unsupported GitHub request");
    if(args.includes("--paginate")) return (await list(path)).map(b=>b.name).join("\n");
    return call(path,args.includes("-H")?flag("-H").replace(/^Accept:\s*/i,""):undefined);
  }
  if(area==="pr"){
    const repo=flag("--repo");
    if(action==="list") return JSON.stringify((await list(`repos/${repo}/pulls?state=open`)).map(p=>({
      number:p.number,title:p.title,headRefName:p.head?.ref,baseRefName:p.base?.ref,url:p.html_url,author:{login:p.user?.login}})));
    const number=args[2];
    if(!/^[1-9]\d*$/.test(number)) throw Error("Invalid pull request");
    if(action==="diff") return call(`repos/${repo}/pulls/${number}`,"application/vnd.github.diff");
    if(action==="comment") return call(`repos/${repo}/issues/${number}/comments`,undefined,
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({body:input})});
  }
  throw Error("Unsupported GitHub request");
}
