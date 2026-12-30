#!/bin/sh
set -eu
export TACIT_PASSWORD="$(cat /run/secrets/migration_password)"
psql -v ON_ERROR_STOP=1 --username postgres --dbname tacit_stage <<'SQL'
\getenv password TACIT_PASSWORD
CREATE ROLE tacit_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'password';
REVOKE ALL ON DATABASE tacit_stage FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE tacit_stage TO tacit_migrator;
SQL
unset TACIT_PASSWORD
