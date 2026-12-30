import {execFileSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {Client} from "pg";

const action=process.argv[2];
const credentials=[".env.pg-admin",".env.pg-migrate"];
function compose(...command) {
  const args=["compose","--env-file","/dev/null","-f","compose.postgres.yaml",...command];
  const options={stdio:"inherit"};
  if(process.platform==="win32") {
    execFileSync("wsl.exe",["-d","Ubuntu","-u","root","--","docker",...args],options);
  } else execFileSync("docker",args,options);
}

if(action==="up") {
  if(!credentials.some(file=>existsSync(file))) {
    for(const file of credentials) writeFileSync(file,randomBytes(32).toString("hex"),{flag:"wx",mode:0o600});
  }
  for(const file of credentials) {
    if(!/^[a-f0-9]{64}$/.test(readFileSync(file,"utf8"))) throw Error("Check local database credentials");
  }
  compose("up","-d","--wait","postgres");
} else if(action==="stop") {
  compose("stop","postgres");
} else if(action!=="check" && action!=="import" && action!=="import-full") throw Error("Unknown postgres command");

if(action!=="stop") {
  const password=readFileSync(credentials[1],"utf8");
  const url="postgresql://tacit_migrator:"+password+"@127.0.0.1:55432/tacit_stage";
  const client=new Client({connectionString:url,connectionTimeoutMillis:5000});
  try {
    await client.connect();
    const {rows:[role]}=await client.query(`SELECT current_database() AS db, current_user AS username,
      current_setting('server_version') AS version, rolsuper,rolcreatedb,rolcreaterole,
      to_regnamespace('tacit_core') IS NOT NULL AS core_imported,
      to_regnamespace('tacit_full') IS NOT NULL AS full_imported
      FROM pg_roles WHERE rolname=current_user`);
    if(!role || role.rolsuper || role.rolcreatedb || role.rolcreaterole ||
       role.username!=="tacit_migrator" || role.db!=="tacit_stage") throw Error("Unexpected staging configuration");
    console.log(role);
  } finally { await client.end(); }
  if(action==="import" || action==="import-full") execFileSync(process.execPath,["--import","tsx","scripts/migrate-postgres.ts",...(action==="import-full"?["--full"]:[]),"--apply-local"],
    {stdio:"inherit",env:{...process.env,TACIT_MIGRATION_URL:url}});
}

// WSL may shut down even with systemd services running. Keep one client
// attached for the container lifetime. pg:stop releases it automatically.
if(action==="up") {
  console.log("PostgreSQL ready. On Windows leave this terminal open. Use npm run pg:stop in another terminal.");
  if(process.platform==="win32") compose("wait","postgres");
}
