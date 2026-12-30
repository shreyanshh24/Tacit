import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

test("local Postgres publishes only on loopback and stores data independently of SQLite",()=>{
  const spec=readFileSync("compose.postgres.yaml","utf8");
  assert.match(spec,/image: postgres:17-alpine/);
  assert.match(spec,/127\.0\.0\.1:55432:5432/);
  assert.match(spec,/pgdata:\/var\/lib\/postgresql\/data/);
  assert.match(spec,/pg_isready/);
  assert.doesNotMatch(spec,/tacit\.db|\.\/data|network_mode:|privileged:|trust\b/);
});

test("only generated local credentials are used and the migration role cannot administer the server",()=>{
  const spec=readFileSync("compose.postgres.yaml","utf8");
  assert.match(spec,/POSTGRES_PASSWORD_FILE:/);
  assert.doesNotMatch(spec,/POSTGRES_PASSWORD:|\.env\.local/);
  const script=readFileSync("scripts/postgres-init.sh","utf8");
  assert.match(script,/CREATE ROLE tacit_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE/);
  assert.match(script,/GRANT CONNECT, CREATE ON DATABASE tacit_stage TO tacit_migrator/);
});

test("Windows keeps WSL active until the specific PostgreSQL container stops",()=>{
  const runner=readFileSync("scripts/local-postgres.mjs","utf8");
  assert.match(runner,/process\.platform==="win32"\) compose\("wait","postgres"\)/);
});
