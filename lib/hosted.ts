/**
 * Hosted mode is one public deployment with a cloud database and no CLI tools,
 * no local files and no background process. Everything here fails closed.
 */
export const hosted=()=>process.env.TACIT_DB_MODE==="hosted";

export function hostedDatabaseUrl(env:Record<string,string|undefined>=process.env){
  let url:URL;
  try{url=new URL(env.DATABASE_URL ?? "");}catch{throw Error("Hosted mode needs DATABASE_URL");}
  if(!["postgres:","postgresql:"].includes(url.protocol)) throw Error("Hosted mode needs a PostgreSQL DATABASE_URL");
  return url;
}

/** Only a database on this same machine may skip encryption. */
export function databaseSsl(url:URL){
  return ["127.0.0.1","localhost","[::1]"].includes(url.hostname)?undefined:{rejectUnauthorized:true};
}

/** node-postgres lets sslmode in the URL replace the ssl option, so drop it. */
export function connectionString(url:URL){
  const clean=new URL(url);
  for(const key of ["sslmode","channel_binding"]) clean.searchParams.delete(key);
  return clean.toString();
}

/** The agents that need no program installed next to the server. */
export const runsHosted=(type:string)=>type==="pr_quality";
