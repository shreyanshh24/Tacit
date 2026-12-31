import {readFileSync} from "node:fs";
import {databaseMode} from "./databaseMode";
import {connectionString,databaseSsl,hostedDatabaseUrl} from "./hosted";
import {basename} from "node:path";
import {Pool} from "pg";
import type {PgExecutor} from "./database";
import type {Transaction} from "./sqlDriver";

type Connection=PgExecutor & {
  release:(discard?:boolean)=>void;
  on?:(event:"error",listener:(error:Error)=>void)=>unknown;
  off?:(event:"error",listener:(error:Error)=>void)=>unknown;
};

export function pinned(pool:{connect():Promise<Connection>}):Transaction{
  return async work=>{
    const client=await pool.connect();
    let discard=false;
    // pg-pool only listens for idle connection failures. A backend can also
    // disappear between statements while the application owns the client.
    let disconnected:Error|undefined;
    const lost=(error:Error)=>{disconnected=error;discard=true;};
    client.on?.("error",lost);
    try{
      await client.query("BEGIN",[]);
      const value=await work(client);
      if(disconnected) throw disconnected;
      await client.query("COMMIT",[]);
      return value;
    }catch(error){
      if(!disconnected) try{await client.query("ROLLBACK",[]);}catch{discard=true;}
      throw error;
    }finally{
      client.off?.("error",lost);
      client.release(discard);
    }
  };
}

const state=globalThis as typeof globalThis & {__rehearsalPool?:Pool;__primaryPool?:Pool;__hostedPool?:Pool};
export function rehearsal(){
  const password=process.env.TACIT_REHEARSAL_PASSWORD;
  const port=Number(process.env.TACIT_REHEARSAL_PORT);
  if(!password || !/^[a-f0-9]{64}$/.test(password) || !Number.isInteger(port) ||
    port<1024 || port>65535 || port===55432 || !basename(process.cwd()).startsWith("tacit-browser-"))
    throw Error("Invalid rehearsal configuration");
  if(!state.__rehearsalPool){
    const pool=new Pool({host:"127.0.0.1",port,user:"tacit_app",database:"tacit_rehearsal",password,
      max:6,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:15000,allowExitOnIdle:true});
    pool.on("error",()=>console.warn("Rehearsal database connection closed"));
    state.__rehearsalPool=pool;
  }
  return state.__rehearsalPool;
}

export function primaryPool(){
  const mode=databaseMode();
  if(mode==="postgres-rehearsal") return rehearsal();
  if(mode==="hosted"){
    if(!state.__hostedPool){
      const url=hostedDatabaseUrl();
      // Neon's pooled address refuses server settings such as statement_timeout,
      // so the limit is kept on this side.
      const pool=new Pool({connectionString:connectionString(url),ssl:databaseSsl(url),max:5,
        connectionTimeoutMillis:15000,idleTimeoutMillis:5000,query_timeout:20000,allowExitOnIdle:true});
      pool.on("error",()=>console.warn("Database connection closed"));
      state.__hostedPool=pool;
    }
    return state.__hostedPool;
  }
  if(mode!=="postgres") throw Error("PostgreSQL is not active");
  if(!state.__primaryPool){
    let password:string;
    try{password=readFileSync(".tacit-local/app","utf8").trim();}
    catch{throw Error("Missing primary credentials");}
    if(!/^[a-f0-9]{64}$/.test(password)) throw Error("Invalid primary credentials");
    const pool=new Pool({host:"127.0.0.1",port:55433,database:"tacit",user:"tacit_app",password,
      max:6,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:15000,allowExitOnIdle:true});
    pool.on("error",()=>console.warn("Local PostgreSQL connection closed"));
    state.__primaryPool=pool;
  }
  return state.__primaryPool;
}
