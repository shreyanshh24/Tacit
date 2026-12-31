import {execFile} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {readdirSync,readFileSync,lstatSync} from "node:fs";
import {join} from "node:path";

const image="node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400";
const cli=process.platform==="win32"?["wsl.exe","-d","Ubuntu","-u","root","--","docker"]:["docker"];

// Only regular source files from a trusted checkout. Never mount the checkout.
function snapshot(root:string){
  const entries:[string,string][]=[];
  let bytes=0;
  function visit(dir:string){
    for(const item of readdirSync(join(root,dir),{withFileTypes:true})){
      if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(item.name)||item.name==="node_modules") continue;
      const name=dir+item.name;
      if(item.isDirectory()){visit(name+"/");continue;}
      if(!item.isFile()||!/(?:\.[cm]?[jt]s|^package\.json)$/.test(name)) continue;
      const file=join(root,name);
      const stat=lstatSync(file);
      if(!stat.isFile()||stat.nlink!==1) throw Error("Unsupported checkout file");
      bytes+=stat.size;
      if(bytes>16*1024*1024||entries.length>=3000) throw Error("Checkout exceeds sandbox copy limit");
      entries.push([name,readFileSync(file,"base64")]);
    }
  }
  visit("");
  return entries;
}

const installer=`
const fs=require("node:fs"),{spawnSync}=require("node:child_process");
if(Object.keys(require("node:os").networkInterfaces()).some(name=>name!=="lo")) process.exit(4);
const {manifest,lock,tarballs}=JSON.parse(fs.readFileSync(0,"utf8"));
tarballs.forEach((data,i)=>fs.writeFileSync("/tmp/"+i+".tgz",Buffer.from(data,"base64"),{flag:"wx"}));
process.chdir("/work");
fs.writeFileSync("package.json",JSON.stringify(manifest));
fs.writeFileSync("package-lock.json",JSON.stringify(lock));
const install=spawnSync("npm",["ci","--offline","--ignore-scripts","--include=dev","--no-audit","--no-fund",
  "--no-update-notifier","--fetch-retries=1","--fetch-timeout=20000","--cache=/tmp/cache",
  "--registry=https://registry.npmjs.org"],{stdio:["ignore","ignore","inherit"]});
if(install.status!==0) process.exit(2);
const archive=spawnSync("tar",["-czf","-","node_modules"],{maxBuffer:32*1024*1024});
if(archive.status!==0) process.exit(3);
process.stdout.write(archive.stdout.toString("base64"));
`;

const bootstrap=`
const fs=require("node:fs"),path=require("node:path"),{spawnSync}=require("node:child_process");
const {entries,args,archive}=JSON.parse(fs.readFileSync(0,"utf8"));
process.chdir("/work");
if(archive && spawnSync("tar",["-xzf","-"],{input:Buffer.from(archive,"base64")}).status!==0)
  process.exit(2);
for(const [name,data] of entries){
  fs.mkdirSync(path.dirname(name),{recursive:true});
  fs.writeFileSync(name,Buffer.from(data,"base64"),{flag:"wx"});
}
const child=spawnSync(process.execPath,args,{stdio:["ignore","inherit","inherit"]});
process.exit(child.status??2);
`;

// Docker's PID 1 owns a second deadline even if the host worker disappears.
const supervisor=`
const child=require("node:child_process").spawn(process.execPath,["-e",process.argv[1]],{stdio:"inherit"});
setTimeout(()=>process.exit(124),Number(process.argv[2]));
child.on("exit",code=>process.exit(code??2));
`;

function stageTimeout(){
  const configured=process.env.TACIT_SANDBOX_TIMEOUT_MS??"90000";
  if(!/^[1-9]\d{0,4}$/.test(configured)||Number(configured)>90000)
    throw Error("TACIT_SANDBOX_TIMEOUT_MS must be between 1 and 90000");
  return Number(configured);
}

function container(stage:"install"|"test",payload:unknown,timeout=stageTimeout()){
  const installing=stage==="install";
  const name="tacit-quality-"+randomUUID();
  const args=[...cli.slice(1),"run","--rm","--pull=never","--name",name,"-i",
    "--label","tacit.quality.worker="+process.pid,"--network=none",
    "--user=1000:1000","--read-only","--cap-drop=ALL","--security-opt=no-new-privileges",
    "--memory=512m","--memory-swap=512m","--cpus=1","--pids-limit=64","--tmpfs=/work:rw,nosuid,nodev,noexec,size=256m,uid=1000,gid=1000",
    "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=96m,mode=1777","-e","CI=true","-e","NODE_ENV=test",
    image,"node","-e",supervisor,installing?installer:bootstrap,String(timeout)];
  return new Promise<{code:number;output:string}>((resolve,reject)=>{
    const proc=execFile(cli[0],args,{timeout,maxBuffer:installing?46_000_000:4_000_000,windowsHide:true,killSignal:"SIGKILL"},(err,output)=>{
      if(!err||(!installing&&err.code===1&&output)) return resolve({code:err?1:0,output});
      const reason=err.code==="ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "output limit exceeded" :
        err.killed||err.code===124 ? "timed out after "+timeout+" ms" :
        err.code===137 ? "was killed. Check the memory limit" : "failed";
      // A killed CLI may leave the container alive. Remove only this run's container.
      execFile(cli[0],[...cli.slice(1),"rm","-f",name],{timeout:10000,windowsHide:true},(cleanup,_,stderr)=>{
        const warning=cleanup&&!/No such container/i.test(stderr) ? " Could not confirm removal of "+name+"." : "";
        reject(Error("Sandbox "+stage+" "+reason+"."+warning));
      });
    });
    proc.stdin?.on("error",()=>{});
    proc.stdin?.end(JSON.stringify(payload));
  });
}

function installInput(cwd:string,source:string){
  const file=join(cwd,"package-lock.json");
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.nlink!==1||stat.size>8*1024*1024) throw Error("Sandbox requires a regular package-lock.json up to 8 MiB");
  const lock=JSON.parse(readFileSync(file,"utf8"));
  const {dependencies,devDependencies,optionalDependencies,peerDependencies,workspaces}=JSON.parse(source);
  const manifest={dependencies,devDependencies,optionalDependencies,peerDependencies};
  if(workspaces||![2,3].includes(lock.lockfileVersion)||!lock.packages?.[""]) throw Error("Unsupported package-lock.json or workspace");
  const pkg=/^(?:node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*\/)*node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*$/;
  function checkSpecs(entry:Record<string,Record<string,string>>){
    for(const key of Object.keys(manifest)){
      for(const [name,spec] of Object.entries(entry[key]??{})){
        if(!pkg.test("node_modules/"+name)||typeof spec!=="string"||!/^[a-zA-Z0-9.*~^<>=| +_-]+$/.test(spec))
          throw Error("Only registry dependency ranges are supported");
      }
    }
  }
  checkSpecs(manifest);
  for(const [path,entry] of Object.entries(lock.packages)){
    if(!path) continue;
    const item=entry as Record<string,string>;
    if(!pkg.test(path)||item.link||typeof item.resolved!=="string"||!/^https:\/\/registry\.npmjs\.org\/(?:@[\w.-]+\/)?[\w-][\w.-]*\/-\/[\w.-]+\.tgz$/.test(item.resolved))
      throw Error("Only public npm registry tarballs are supported");
    if(typeof item.integrity!=="string"||!/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity)) throw Error("Missing SHA-512 integrity");
    checkSpecs(entry as Record<string,Record<string,string>>);
  }
  // Discard legacy dependency trees and root scripts/configuration.
  return {manifest,lock:{lockfileVersion:3,packages:{...lock.packages,"":manifest}}};
}

// Validate the entire lock before the first request. Never unpack package bytes on the host.
async function installOffline(input:ReturnType<typeof installInput>){
  const budget=stageTimeout();
  const deadline=performance.now()+budget;
  const abort=new AbortController();
  const timer=setTimeout(()=>abort.abort(),budget);
  const tarballs:string[]=[];
  const downloads=new Map<string,number>();
  const pending:{url:string; integrity:string}[]=[];
  let bytes=0;
  try{
    for(const [path,value] of Object.entries(input.lock.packages)){
      if(!path) continue;
      const item=value as {resolved:string;integrity:string};
      const key=item.resolved+" "+item.integrity;
      if(!downloads.has(key)){
        if(pending.length>=1000) throw Error("Sandbox package count limit exceeded");
        downloads.set(key,pending.length);
        pending.push({url:item.resolved,integrity:item.integrity});
      }
      item.resolved="file:/tmp/"+downloads.get(key)+".tgz";
    }
    let next=0;
    async function download(){
      while(next<pending.length){
        const i=next++;
        const {url,integrity}=pending[i];
        const response=await fetch(url,{redirect:"error",credentials:"omit",signal:abort.signal});
        if(response.status!==200||!response.body) throw Error("Sandbox registry download rejected");
        const chunks:Uint8Array[]=[];
        const reader=response.body.getReader();
        for(;;){
          const {done,value:chunk}=await reader.read();
          if(done) break;
          bytes+=chunk.length;
          if(bytes>24*1024*1024) throw Error("Sandbox package download limit exceeded");
          chunks.push(chunk);
        }
        const data=Buffer.concat(chunks);
        if("sha512-"+createHash("sha512").update(data).digest("base64")!==integrity)
          throw Error("Sandbox package integrity mismatch");
        tarballs[i]=data.toString("base64");
      }
    }
    await Promise.all(Array.from({length:6},download));
  }catch(error){
    if(abort.signal.aborted) throw Error("Sandbox install timed out after "+budget+" ms");
    if(error instanceof Error&&error.message.startsWith("Sandbox ")) throw error;
    throw Error("Sandbox registry download failed");
  }finally{
    clearTimeout(timer);
    abort.abort();
  }
  const remaining=Math.floor(deadline-performance.now());
  if(remaining<=0) throw Error("Sandbox install timed out after "+budget+" ms");
  return (await container("install",{...input,tarballs},remaining)).output;
}

export async function sandboxTests(cwd:string,files:string[],args:string[],install:boolean){
  const entries=snapshot(cwd);
  if(!files.length||files.length>5||files.some(f=>!entries.some(([name])=>name===f) ||
    !/\.(test|spec)\.[cm]?[jt]s$/.test(f))) throw Error("Invalid sandbox test selection");
  let archive="";
  if(install){
    const source=entries.find(([name])=>name==="package.json");
    if(!source) throw Error("Missing package manifest");
    const input=installInput(cwd,Buffer.from(source[1],"base64").toString("utf8"));
    archive=await installOffline(input);
    if(!archive) throw Error("Empty dependency archive");
  }
  return container("test",{entries,args,archive});
}
