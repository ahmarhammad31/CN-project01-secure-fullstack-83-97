#!/usr/bin/env bash
#
# VM2 (bscs25083-api, 192.168.83.20): PostgreSQL, local-only - PDF Part 2.3.
#
#   sudo ./deploy/scripts/setup-db-vm2.sh
#
# Run this from the repository root, on VM2, BEFORE deploy/scripts/setup-api-vm2.sh.
# Safe to re-run: it converges on the same state and never drops the database.
#
# What it does, and why each step is a security control:
#   1. installs PostgreSQL from the Ubuntu archive;
#   2. listen_addresses = '127.0.0.1'   - the database socket exists on the
#      loopback interface only, so no packet from the lab network (not even from
#      VM1) can reach it. This is why the firewall needs no rule for 5432;
#   3. password_encryption = scram-sha-256 - passwords are stored as a SCRAM
#      verifier, not as an MD5 hash of password+username;
#   4. ONE TCP line in pg_hba.conf, for one database, one role and one address:
#        host donorlab lab_app 127.0.0.1/32 scram-sha-256
#      every other host/hostssl/hostnossl line is commented out;
#   5. creates the role lab_app and the database donorlab it owns - a dedicated
#      unprivileged account, never the postgres superuser;
#   6. loads backend/sql/schema.sql AS lab_app over TCP to 127.0.0.1, which also
#      proves rule 4 and the password actually work;
#   7. checks with `ss -tulnp` that 5432 is bound to 127.0.0.1 and nothing else.
#
# The password comes from /etc/lab-api/env (created here if it does not yet
# exist, see deploy/scripts/lab-env.sh) so that this script and the API script
# always agree on it. It is never printed.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SCHEMA_FILE="$REPO_ROOT/backend/sql/schema.sql"

# shellcheck source=deploy/scripts/lab-env.sh
. "$SCRIPT_DIR/lab-env.sh"

lab_require_root
lab_banner "VM2 database setup (PostgreSQL, 127.0.0.1 only)" "bscs25083-api"

[ -f "$SCHEMA_FILE" ] || lab_die "cannot find $SCHEMA_FILE - run this from the cloned repository"

# --- 1. install -------------------------------------------------------------

if command -v psql >/dev/null 2>&1 && [ -d /etc/postgresql ]; then
  echo "[db] PostgreSQL is already installed"
else
  echo "[db] installing PostgreSQL"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y postgresql postgresql-client
fi

# Make sure the cluster is running before we ask it anything.
systemctl enable --now postgresql >/dev/null 2>&1 || true
systemctl start postgresql

# Ask the running server where its files are, rather than guessing the version
# directory - this works on 22.04 (PostgreSQL 14) and 24.04 (PostgreSQL 16) alike.
PG_CONF="$(sudo -u postgres psql -tAc 'SHOW config_file')"
PG_HBA="$(sudo -u postgres psql -tAc 'SHOW hba_file')"
PG_VERSION="$(sudo -u postgres psql -tAc 'SHOW server_version')"
echo "[db] PostgreSQL $PG_VERSION"
echo "[db] config: $PG_CONF"
echo "[db] hba:    $PG_HBA"

# --- 2. postgresql.conf: listen on loopback only ----------------------------

set_pg_conf() {
  local key="$1" value="$2"
  # Replace an existing ACTIVE setting (a line that is not commented out),
  # otherwise append one. Commented defaults are left alone so the file still
  # documents what the stock value was.
  if grep -Eq "^[[:space:]]*${key}[[:space:]]*=" "$PG_CONF"; then
    sed -i -E "s|^[[:space:]]*${key}[[:space:]]*=.*|${key} = ${value}|" "$PG_CONF"
  else
    printf '\n# set by deploy/scripts/setup-db-vm2.sh\n%s = %s\n' "$key" "$value" >>"$PG_CONF"
  fi
}

cp -n "$PG_CONF" "${PG_CONF}.lab-backup" 2>/dev/null || true

# The single most important line in this script. 'localhost' would also work but
# can resolve to ::1 as well; the literal address makes `ss -tulnp` show exactly
# one listener and matches DB_HOST=127.0.0.1 in the API's environment.
set_pg_conf listen_addresses "'127.0.0.1'"
set_pg_conf port "$LAB_DB_PORT"
# Default on PostgreSQL 14+, set explicitly because the pg_hba line below demands
# scram-sha-256 and a role whose password was stored as md5 could never satisfy it.
set_pg_conf password_encryption "scram-sha-256"

echo "[db] postgresql.conf now says:"
grep -E "^[[:space:]]*(listen_addresses|port|password_encryption)[[:space:]]*=" "$PG_CONF" | sed 's/^/      /'

# --- 3. pg_hba.conf: exactly one TCP rule -----------------------------------

HBA_BEGIN="# >>> lab (donorlab) managed block - setup-db-vm2.sh"
HBA_END="# <<< lab (donorlab) managed block"
HBA_RULE="host    donorlab    lab_app    127.0.0.1/32    scram-sha-256"

cp -n "$PG_HBA" "${PG_HBA}.lab-backup" 2>/dev/null || true

HBA_TMP="$(mktemp)"
# Strip any previous managed block, then comment out every remaining ACTIVE TCP
# rule. Ubuntu ships two of them ("host all all 127.0.0.1/32" and the ::1 one),
# and the PDF asks for a dedicated user allowed to connect only from localhost -
# "all all" is the opposite of that. Lines that are already commented do not
# match, so re-running this does not keep adding comment markers.
awk -v b="$HBA_BEGIN" -v e="$HBA_END" '
  $0 == b { inblock = 1; next }
  $0 == e { inblock = 0; next }
  inblock { next }
  # Blank lines are held back and only emitted once a real line follows, so the
  # blank line that separates the appended block below is not kept on the next
  # run - otherwise the file would grow by two lines every time this is re-run.
  /^[[:space:]]*$/ { pending++; next }
  {
    for (i = 0; i < pending; i++) print ""
    pending = 0
    if ($0 ~ /^[[:space:]]*(host|hostssl|hostnossl)[[:space:]]/)
      print "# disabled by setup-db-vm2.sh: " $0
    else
      print
  }
' "$PG_HBA" >"$HBA_TMP"

{
  printf '\n%s\n' "$HBA_BEGIN"
  printf '# The only way in over TCP: one database, one role, one source address,\n'
  printf '# and a password method that never puts the password on the wire.\n'
  printf '# "local" (unix socket) peer rules above are left in place so that\n'
  printf '# `sudo -u postgres psql` still works for administration.\n'
  printf '%s\n' "$HBA_RULE"
  printf '%s\n' "$HBA_END"
} >>"$HBA_TMP"

install -m 640 -o postgres -g postgres "$HBA_TMP" "$PG_HBA"
rm -f "$HBA_TMP"

echo "[db] active TCP rules in pg_hba.conf (there must be exactly one):"
grep -E "^[[:space:]]*(host|hostssl|hostnossl)[[:space:]]" "$PG_HBA" | sed 's/^/      /'

hba_count="$(grep -Ec "^[[:space:]]*(host|hostssl|hostnossl)[[:space:]]" "$PG_HBA" || true)"
[ "$hba_count" -eq 1 ] || lab_die "expected 1 active TCP rule in $PG_HBA, found $hba_count"

# --- 4. apply the configuration ---------------------------------------------

echo "[db] restarting PostgreSQL to apply listen_addresses"
systemctl restart postgresql

# Wait for it rather than assume: a restart is not instant.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if pg_isready -h 127.0.0.1 -p "$LAB_DB_PORT" >/dev/null 2>&1; then break; fi
  sleep 1
done
pg_isready -h 127.0.0.1 -p "$LAB_DB_PORT" || lab_die "PostgreSQL is not accepting connections on 127.0.0.1:$LAB_DB_PORT"

# --- 5. role and database ---------------------------------------------------

# Creates /etc/lab-api/env on first run; otherwise reuses the password already in
# it, so the API service and the database never disagree.
lab_ensure_env_file
lab_load_env

echo "[db] ensuring role $DB_USER and database $DB_NAME"

# The SQL is fed on STDIN, not with `psql -c "..."`. An argument would put the
# password into the process command line, where any user on the machine could
# read it with `ps`. Nothing below is echoed.
#
# $lab_pw$...$lab_pw$ is PostgreSQL dollar-quoting: it needs no escaping, and the
# generated password is base64 so it cannot contain the closing tag.
sudo -u postgres psql -v ON_ERROR_STOP=1 --quiet <<SQL
DO \$do\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$DB_USER') THEN
    CREATE ROLE $DB_USER LOGIN;
  END IF;
END
\$do\$;

-- Set (or re-set) the password every run, so the role always matches the value
-- in /etc/lab-api/env. NOSUPERUSER/NOCREATEDB/NOCREATEROLE is the default for
-- CREATE ROLE, and is stated here so the least-privilege intent is explicit.
ALTER ROLE $DB_USER WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  PASSWORD \$lab_pw\$${DB_PASSWORD}\$lab_pw\$;

-- CREATE DATABASE cannot run inside a transaction block, so it is generated as
-- text and executed by psql's \gexec only when the database is missing.
SELECT 'CREATE DATABASE $DB_NAME OWNER $DB_USER'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '$DB_NAME')\gexec
SQL

# Revoke the implicit "every role may create objects in public" that PostgreSQL
# versions before 15 grant. On 15+ this is already the default; running it twice
# is harmless.
sudo -u postgres psql -v ON_ERROR_STOP=1 --quiet -d "$DB_NAME" <<SQL
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO $DB_USER;
SQL

echo "[db] role and database ready"

# --- 6. load the schema AS lab_app, over TCP --------------------------------

# Loading it as lab_app (not as postgres) means lab_app OWNS the tables and no
# extra GRANTs are needed. Doing it over 127.0.0.1 rather than the unix socket
# exercises exactly the path the API uses, so a mistake in pg_hba.conf or in the
# password is caught here instead of at the first HTTP request.
#
# The password goes into a temporary PGPASSFILE at mode 0600 rather than into
# PGPASSWORD or the command line: environment and argv are both readable by
# other processes of the same user, a 0600 file is not. The trap removes it even
# if psql fails.
PGPASS_TMP="$(mktemp)"
trap 'rm -f "$PGPASS_TMP"' EXIT
chmod 600 "$PGPASS_TMP"
printf '127.0.0.1:%s:%s:%s:%s\n' "$LAB_DB_PORT" "$DB_NAME" "$DB_USER" "$DB_PASSWORD" >"$PGPASS_TMP"

echo "[db] loading $SCHEMA_FILE as $DB_USER over TCP 127.0.0.1:$LAB_DB_PORT"
PGPASSFILE="$PGPASS_TMP" psql \
  "host=127.0.0.1 port=$LAB_DB_PORT dbname=$DB_NAME user=$DB_USER sslmode=disable" \
  -v ON_ERROR_STOP=1 --quiet -f "$SCHEMA_FILE"

echo "[db] tables now in $DB_NAME:"
PGPASSFILE="$PGPASS_TMP" psql \
  "host=127.0.0.1 port=$LAB_DB_PORT dbname=$DB_NAME user=$DB_USER sslmode=disable" \
  -tAc "\dt" | sed 's/^/      /'

rm -f "$PGPASS_TMP"
trap - EXIT

# --- 7. verify the listening socket -----------------------------------------

echo
echo "----- ss -tulnp | grep $LAB_DB_PORT  (evidence for Part 2.3) -----"
ss -tulnp | grep -E "[:.]${LAB_DB_PORT}([^0-9]|$)" || echo "(no socket found on $LAB_DB_PORT)"
echo

# The assertion behind the screenshot: every listening socket on 5432 must be
# 127.0.0.1. A '*' or '0.0.0.0' here would mean the database is on the lab
# network and the whole Part 2.3 / Part 4 argument falls apart.
bad_listeners="$(ss -tuln | awk 'NR > 1 { print $5 }' | grep -E "[:.]${LAB_DB_PORT}$" | grep -v "^127\.0\.0\.1:${LAB_DB_PORT}$" || true)"
if [ -n "$bad_listeners" ]; then
  echo "FAIL: PostgreSQL is listening somewhere other than 127.0.0.1:" >&2
  printf '%s\n' "$bad_listeners" >&2
  exit 1
fi

cat <<EOF
OK. PostgreSQL $PG_VERSION is listening on 127.0.0.1:$LAB_DB_PORT only.

  database : $DB_NAME
  role     : $DB_USER  (password is in /etc/lab-api/env, mode 0600, not printed)
  pg_hba   : one TCP rule - $HBA_RULE

Checks you can repeat for the report (all on bscs25083-api):
  sudo ss -tulnp | grep $LAB_DB_PORT
  sudo grep -E '^\s*listen_addresses' $PG_CONF
  sudo grep -E '^\s*host' $PG_HBA
  psql "host=127.0.0.1 dbname=$DB_NAME user=$DB_USER" -c '\dt'   # will ask for the password

Next step:  sudo ./deploy/scripts/setup-api-vm2.sh
EOF
