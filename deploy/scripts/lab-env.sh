#!/usr/bin/env bash
#
# Shared secret handling for VM2 (bscs25083-api). This file is SOURCED by
# deploy/scripts/setup-db-vm2.sh and deploy/scripts/setup-api-vm2.sh - it is not
# meant to be run on its own.
#
# THE PROBLEM IT SOLVES
#   Two scripts need the SAME database password: the database script creates the
#   PostgreSQL role with it, and the API script must hand the identical value to
#   the service. If each generated its own, the API would start and then fail
#   every request with an authentication error.
#
# THE RULE
#   /etc/lab-api/env is the single source of truth on this machine. Whichever of
#   the two scripts runs first creates it, with freshly generated secrets;
#   whichever runs second reads the existing file and changes nothing. That is
#   what "created ONCE" means here, and it is why the scripts can be run in
#   either order and re-run safely.
#
# WHY THE SECRETS LIVE IN A FILE AND NOT IN THE UNIT OR THE COMMAND LINE
#   A systemd unit file is world-readable through `systemctl cat`, and a command
#   line is world-readable through `ps`. An EnvironmentFile at mode 0600 is not.
#
# NOTHING IN THIS FILE EVER PRINTS A SECRET. Values go from `openssl rand`
# straight into the file through a redirect; they are never echoed, never logged
# and never passed as a command-line argument.

LAB_ENV_FILE="${LAB_ENV_FILE:-/etc/lab-api/env}"
LAB_ENV_DIR="$(dirname "$LAB_ENV_FILE")"
LAB_SERVICE_USER="${LAB_SERVICE_USER:-labapi}"

# Values that are fixed by the project, not secret, and identical on every run.
LAB_BIND_HOST="${LAB_BIND_HOST:-192.168.83.20}"   # VM2's lab address
LAB_API_PORT="${LAB_API_PORT:-8000}"
LAB_DB_HOST="${LAB_DB_HOST:-127.0.0.1}"           # literal IPv4, never "localhost"
LAB_DB_PORT="${LAB_DB_PORT:-5432}"
LAB_DB_USER="${LAB_DB_USER:-lab_app}"
LAB_DB_NAME="${LAB_DB_NAME:-donorlab}"

# --- helpers ----------------------------------------------------------------

lab_die() {
  echo "ERROR: $*" >&2
  exit 1
}

lab_require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    lab_die "this script must run as root:  sudo $0"
  fi
}

# The unprivileged account the API runs as. --system gives it no login shell and
# no password, so it cannot be used to log in; --no-create-home because the
# service only ever reads /opt/lab-api.
lab_ensure_service_user() {
  if id -u "$LAB_SERVICE_USER" >/dev/null 2>&1; then
    echo "[env] system user $LAB_SERVICE_USER already exists"
  else
    adduser --system --group --no-create-home "$LAB_SERVICE_USER"
    echo "[env] created system user $LAB_SERVICE_USER"
  fi
}

# Creates /etc/lab-api/env if it is missing. Does nothing at all if it exists.
#
# An already-exported DB_PASSWORD / JWT_SECRET / ENCRYPTION_KEY is adopted on
# first creation (useful if you are rebuilding a VM and must keep the existing
# database password); otherwise each is generated here.
lab_ensure_env_file() {
  lab_ensure_service_user

  # 0750 root:labapi - the service account can traverse into the directory, no
  # other unprivileged user can even list it. An explicit -m means the result
  # does not depend on the invoking shell's umask.
  install -d -m 0750 -o root -g "$LAB_SERVICE_USER" "$LAB_ENV_DIR"

  if [ -f "$LAB_ENV_FILE" ]; then
    echo "[env] $LAB_ENV_FILE already exists - keeping the secrets already in it"
    # Repair the permissions in case the file was created by hand.
    chown "root:$LAB_SERVICE_USER" "$LAB_ENV_FILE"
    chmod 600 "$LAB_ENV_FILE"
    return 0
  fi

  echo "[env] creating $LAB_ENV_FILE with freshly generated secrets"

  # 48 raw bytes -> 64 base64 characters, comfortably over the 32-character
  # minimum the API enforces.
  local jwt_secret;     jwt_secret="${JWT_SECRET:-$(openssl rand -base64 48 | tr -d '\n')}"
  # Exactly 32 raw bytes: AES-256 takes a 256-bit key and the API refuses to
  # start if the value decodes to any other length.
  local encryption_key; encryption_key="${ENCRYPTION_KEY:-$(openssl rand -base64 32 | tr -d '\n')}"
  # 24 raw bytes -> 32 base64 characters. base64 output contains only
  # A-Z a-z 0-9 + / = : no quote, colon or backslash, so it is safe to put in an
  # SQL string literal and in a .pgpass line without any escaping.
  local db_password;    db_password="${DB_PASSWORD:-$(openssl rand -base64 24 | tr -d '\n')}"

  # The whole write happens in a SUBSHELL with umask 077, so the file is never
  # readable by anyone else even for the instant between creation and chmod -
  # and so the restrictive umask does not leak into the rest of the calling
  # script (a umask of 077 during `npm ci` would leave /opt/lab-api unreadable
  # by the service account and the API would not start).
  (
    umask 077
    cat >"$LAB_ENV_FILE" <<EOF
# Environment for lab-api.service on VM2 (bscs25083-api).
#
# Created by deploy/scripts/lab-env.sh. REAL SECRETS - this file is mode 0600 and
# must never be copied into the repository, the report or a screenshot.
#
# systemd reads this file as root (PID 1) and only then drops to the $LAB_SERVICE_USER
# user, so the service itself never needs read permission on it.
#
# To rotate a secret: edit the value here, then
#   sudo systemctl restart lab-api
# Rotating ENCRYPTION_KEY makes every phone number already in the database
# undecryptable, and rotating JWT_SECRET invalidates every session in flight.

# --- HTTP listener ---
PORT=$LAB_API_PORT
BIND_HOST=$LAB_BIND_HOST
HOST_IP=$LAB_BIND_HOST
LAB_SUBNET_PREFIX=192.168.

# --- PostgreSQL (local only, over TCP to 127.0.0.1) ---
DB_HOST=$LAB_DB_HOST
DB_PORT=$LAB_DB_PORT
DB_USER=$LAB_DB_USER
DB_PASSWORD=$db_password
DB_NAME=$LAB_DB_NAME

# --- JSON Web Tokens ---
JWT_SECRET=$jwt_secret
JWT_EXPIRES_SECONDS=900

# --- Encryption at rest (phone numbers), base64 of 32 bytes ---
ENCRYPTION_KEY=$encryption_key

# --- Cookie ---
# true: VM2 is behind the HTTPS reverse proxy on VM1, so the session cookie must
# never be sent over a plain-http connection.
COOKIE_SECURE=true
EOF
  )

  chown "root:$LAB_SERVICE_USER" "$LAB_ENV_FILE"
  chmod 600 "$LAB_ENV_FILE"
  echo "[env] $LAB_ENV_FILE created (mode 0600). Its contents are not printed."
}

# Loads /etc/lab-api/env into this shell's environment so the calling script can
# use $DB_PASSWORD, $DB_NAME and so on.
#
# It parses KEY=value lines rather than `source`-ing the file: sourcing would
# execute whatever is in it, and a configuration file should be data, not code.
lab_load_env() {
  [ -f "$LAB_ENV_FILE" ] || lab_die "$LAB_ENV_FILE does not exist - run lab_ensure_env_file first"

  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|'#'*)  continue ;;
      [A-Z]*=*) ;;
      *)        continue ;;
    esac
    key="${line%%=*}"
    value="${line#*=}"
    export "$key=$value"
  done <"$LAB_ENV_FILE"

  [ -n "${DB_PASSWORD:-}" ] || lab_die "DB_PASSWORD missing from $LAB_ENV_FILE"
  [ -n "${DB_USER:-}" ]     || lab_die "DB_USER missing from $LAB_ENV_FILE"
  [ -n "${DB_NAME:-}" ]     || lab_die "DB_NAME missing from $LAB_ENV_FILE"
}

# Prints the banner every script starts with, so a screenshot of the run carries
# the proof that it happened on the right machine (the PDF will not mark a
# screenshot that does not show the hostname).
lab_banner() {
  local title="$1"
  local expected="${2:-bscs25083-api}"
  echo "=============================================================="
  echo " $title"
  echo " host: $(hostname)    (expected: $expected)"
  echo " date: $(date -Is)"
  echo "=============================================================="
  if [ "$(hostname)" != "$expected" ]; then
    echo "WARNING: hostname is not $expected. Set it first:" >&2
    echo "  sudo hostnamectl set-hostname $expected && exec bash" >&2
  fi
  echo
}
