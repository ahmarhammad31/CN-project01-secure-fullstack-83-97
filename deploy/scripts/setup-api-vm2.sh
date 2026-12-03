#!/usr/bin/env bash
#
# VM2 (bscs25083-api, 192.168.83.20): the Express API as a systemd service.
# PDF Part 2.3 and Appendix B.6.
#
#   sudo ./deploy/scripts/setup-api-vm2.sh                 # full setup
#   sudo ./deploy/scripts/setup-api-vm2.sh --seed-admin    # create/reset the admin only
#   sudo ./deploy/scripts/setup-api-vm2.sh --help
#
# Run this from the repository root, on VM2, AFTER deploy/scripts/setup-db-vm2.sh.
# Safe to re-run: it redeploys the code and restarts the service, and it never
# rewrites /etc/lab-api/env once that file exists.
#
# What it does:
#   1. installs Node.js 22 from NodeSource (Ubuntu's own archive is too old);
#   2. creates the unprivileged system account labapi;
#   3. copies backend/ to /opt/lab-api (no .env, no node_modules, no .git) and
#      runs `npm ci --omit=dev` so the installed tree matches package-lock.json;
#   4. creates /etc/lab-api/env ONCE, mode 0600, with generated JWT_SECRET,
#      ENCRYPTION_KEY and DB_PASSWORD - the same DB_PASSWORD the database script
#      uses, because both read this one file (see deploy/scripts/lab-env.sh);
#   5. installs backend/deploy/lab-api.service, enables and starts it;
#   6. shows `systemctl status` and the /health response as evidence.
#
# NO SECRET IS EVER PRINTED by this script, including the admin password, which
# is read from a hidden prompt and passed to the seeding program in its
# environment - never on a command line (`ps`) and never written to a file.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

APP_DIR=/opt/lab-api
UNIT_SRC="$APP_DIR/deploy/lab-api.service"
UNIT_DST=/etc/systemd/system/lab-api.service
NODE_MAJOR=22

# shellcheck source=deploy/scripts/lab-env.sh
. "$SCRIPT_DIR/lab-env.sh"

HEALTH_URL="http://${LAB_BIND_HOST}:${LAB_API_PORT}/api/v1/health"

usage() {
  sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# ---------------------------------------------------------------------------
# admin account - hidden prompt
# ---------------------------------------------------------------------------
#
# There is no API route that can grant the admin role (POST /auth/register always
# writes role 'user'), so shell access to this machine is deliberately the only
# way to create an administrator.
seed_admin() {
  lab_load_env

  local email="${ADMIN_EMAIL:-admin@lab.local}"
  local pass1 pass2

  echo "Create or reset the admin account on $(hostname)."
  echo "  email: $email   (override with: sudo ADMIN_EMAIL=you@lab.local $0 --seed-admin)"
  echo "  The password is NOT echoed, NOT saved to any file and NOT written to the shell history."
  echo

  # -s turns off terminal echo: the password never appears on screen, so it is
  # safe to run this during a screen share or with a screenshot in progress.
  # -r stops backslashes being treated as escapes.
  read -r -s -p "  Admin password (8-72 chars, at least one letter and one digit): " pass1
  echo
  read -r -s -p "  Repeat it: " pass2
  echo

  [ "$pass1" = "$pass2" ] || lab_die "the two passwords are not the same - nothing was changed"

  # The same rules the API and scripts/seed-admin.js enforce, checked here so the
  # user gets the message before a database round trip.
  if [ "${#pass1}" -lt 8 ] || [ "${#pass1}" -gt 72 ]; then
    lab_die "the password must be 8 to 72 characters"
  fi
  case "$pass1" in
    *[A-Za-z]*) ;;
    *) lab_die "the password must contain at least one letter" ;;
  esac
  case "$pass1" in
    *[0-9]*) ;;
    *) lab_die "the password must contain at least one digit" ;;
  esac

  [ -d "$APP_DIR/node_modules" ] || lab_die "$APP_DIR is not deployed yet - run $0 without --seed-admin first"

  # Exported into the environment of this one short-lived node process rather
  # than passed as an argument: /proc/<pid>/cmdline is readable by every user on
  # the machine, /proc/<pid>/environ is readable only by its owner (root here).
  # scripts/seed-admin.js prints the email address and never the password.
  (
    cd "$APP_DIR"
    export ADMIN_EMAIL="$email"
    export ADMIN_PASSWORD="$pass1"
    node scripts/seed-admin.js
  )

  unset pass1 pass2

  cat <<EOF

Done. Log in from the Mac through VM1:
  https://bscs25083-web/login      (or https://192.168.83.10/login with -k / a warning)

If you ever forget it, run this again: the account is reset, not duplicated.
EOF
}

# ---------------------------------------------------------------------------
# argument handling
# ---------------------------------------------------------------------------

MODE=full
case "${1:-}" in
  '')            MODE=full ;;
  --seed-admin)  MODE=seed ;;
  -h|--help)     usage; exit 0 ;;
  *)             echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
esac

lab_require_root

if [ "$MODE" = seed ]; then
  lab_banner "VM2 admin account" "bscs25083-api"
  seed_admin
  exit 0
fi

lab_banner "VM2 API setup (Express service on ${LAB_BIND_HOST}:${LAB_API_PORT})" "bscs25083-api"

[ -d "$REPO_ROOT/backend" ] || lab_die "cannot find $REPO_ROOT/backend - run this from the cloned repository"
[ -f "$REPO_ROOT/backend/deploy/lab-api.service" ] || lab_die "backend/deploy/lab-api.service is missing"

# --- 1. Node.js 22 ----------------------------------------------------------

node_major=""
if command -v node >/dev/null 2>&1; then
  node_major="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
fi

if [ -n "$node_major" ] && [ "$node_major" -ge "$NODE_MAJOR" ]; then
  echo "[api] Node $(node -v) is already installed"
else
  echo "[api] installing Node.js ${NODE_MAJOR}.x from NodeSource (needs the NAT adapter to be up)"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y ca-certificates curl gnupg rsync

  # The signing key is stored as a keyring and referenced with signed-by=, so apt
  # will only ever accept packages from this repository if they carry NodeSource's
  # signature - and that trust is scoped to this one repository, not to every
  # repository on the system (which is what the old apt-key added to).
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /usr/share/keyrings/nodesource.gpg
  chmod 0644 /usr/share/keyrings/nodesource.gpg

  printf 'deb [arch=%s signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_%s.x nodistro main\n' \
    "$(dpkg --print-architecture)" "$NODE_MAJOR" >/etc/apt/sources.list.d/nodesource.list

  apt-get update
  apt-get install -y nodejs
  echo "[api] installed Node $(node -v)"
fi

command -v rsync >/dev/null 2>&1 || apt-get install -y rsync
command -v curl  >/dev/null 2>&1 || apt-get install -y curl

# --- 2. service account -----------------------------------------------------

lab_ensure_service_user

# --- 3. deploy the code -----------------------------------------------------

echo "[api] copying backend/ to $APP_DIR"
install -d -m 0755 -o root -g root "$APP_DIR"

# --delete so a file removed from the repository also disappears from the server.
# Excluded paths are protected from that deletion as well, which is why the
# installed node_modules below survives a redeploy.
#   .env        real secrets - they belong in /etc/lab-api/env, not next to the code
#   node_modules  rebuilt here by npm ci, for this machine's architecture
rsync -a --delete \
  --exclude node_modules \
  --exclude .env \
  --exclude .git \
  "$REPO_ROOT/backend/" "$APP_DIR/"

echo "[api] npm ci --omit=dev (production dependencies only)"
( cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund )

# The service may READ its own code and must never be able to WRITE it: if the
# API is ever compromised, the attacker cannot leave a modified file behind that
# survives a restart. Owner root, everyone else read + traverse.
chown -R root:root "$APP_DIR"
chmod -R u=rwX,go=rX "$APP_DIR"

# --- 4. secrets -------------------------------------------------------------

# Creates /etc/lab-api/env only if it does not already exist. If setup-db-vm2.sh
# ran first, this reuses the DB_PASSWORD already in it, so the service and the
# database agree.
lab_ensure_env_file

if [ ! -s "$LAB_ENV_FILE" ]; then
  lab_die "$LAB_ENV_FILE is empty"
fi
echo "[api] $LAB_ENV_FILE  $(stat -c '%A %U:%G' "$LAB_ENV_FILE")   (contents not shown)"

# --- 5. systemd -------------------------------------------------------------

echo "[api] installing $UNIT_DST"
install -m 0644 -o root -g root "$UNIT_SRC" "$UNIT_DST"
systemctl daemon-reload
systemctl enable lab-api >/dev/null
systemctl restart lab-api

# Wait for the service instead of assuming: npm ci may have just pulled a lot of
# files and the first start compiles nothing, but PostgreSQL may still be warming up.
echo -n "[api] waiting for $HEALTH_URL "
api_up=no
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then api_up=yes; break; fi
  echo -n "."
  sleep 1
done
echo

# --- 6. evidence ------------------------------------------------------------

echo
echo "----- systemctl status lab-api -----"
systemctl status lab-api --no-pager -l || true

echo
echo "----- ss -tulnp | grep ${LAB_API_PORT}   (must be ${LAB_BIND_HOST}:${LAB_API_PORT}, not 0.0.0.0) -----"
ss -tulnp | grep -E "[:.]${LAB_API_PORT}([^0-9]|$)" || echo "(nothing listening on ${LAB_API_PORT})"

echo
echo "----- curl $HEALTH_URL -----"
curl -sS -i --max-time 5 "$HEALTH_URL" || true
echo

if [ "$api_up" != yes ]; then
  cat >&2 <<EOF

FAIL: the API did not answer on $HEALTH_URL.
Look at the log first - it names the problem:
  sudo journalctl -u lab-api -n 50 --no-pager
Common causes:
  * "Configuration error" -> a variable is missing from $LAB_ENV_FILE
  * database false        -> PostgreSQL is down, or the role/password do not match;
                             re-run sudo ./deploy/scripts/setup-db-vm2.sh
  * EADDRNOTAVAIL         -> ${LAB_BIND_HOST} is not on this machine; check ip -br addr
EOF
  exit 1
fi

cat <<EOF

OK. lab-api is running on ${LAB_BIND_HOST}:${LAB_API_PORT} as the labapi user.

The "database" field above must read true. If it reads false the API is healthy
but PostgreSQL is not reachable - that is exactly the fault the PDF's Part 6 list
describes, and /health is how you tell the two apart.

Next steps
  1. Create the admin account (hidden password prompt):
       sudo ./deploy/scripts/setup-api-vm2.sh --seed-admin
  2. Set up VM1 (certificate, Nginx, frontend) - see docs/VM-RUNBOOK.md step 8.
  3. Enable the firewalls LAST, once everything works:
       sudo ./ufw/vm2-api.sh      # on this machine
       sudo ./ufw/vm1-web.sh      # on bscs25083-web

Useful afterwards (all on bscs25083-api):
  sudo journalctl -u lab-api -f          # one morgan line per request
  sudo systemctl restart lab-api
  sudo systemctl is-enabled lab-api      # must say "enabled": it starts on boot
EOF
