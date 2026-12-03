#!/usr/bin/env bash
#
# VM2 (bscs25083-api, 192.168.83.20) firewall - PDF Part 4 / Appendix B.5.
#
#   sudo ./ufw/vm2-api.sh
#
# What this VM must accept:
#   8000/tcp from 192.168.83.10 ONLY  the API, reachable only from Nginx on VM1
#   22/tcp   from 192.168.83.1  ONLY  SSH administration from the host/Mac
#   5432/tcp NO RULE AT ALL           PostgreSQL. See the note below.
#   everything else                   denied by the default policy
#
# Why there is deliberately no rule for 5432: the database already listens on
# 127.0.0.1 only, so no packet from the network can reach it even with the
# firewall off. Adding "deny 5432" would be noise. Leaving it to the default-deny
# policy gives the two independent layers the PDF asks about (defence in depth):
#   - before UFW: nmap reports 5432 "closed"   (the packet arrives, nothing listens)
#   - after  UFW: nmap reports 5432 "filtered" (UFW drops it before any socket)
#
# Order matters (Appendix B.5): the SSH rule is added BEFORE `ufw enable`. Keep the
# SSH session you are using open until the final status output looks right.
#
# Safe to re-run: every ufw command below is idempotent, and nothing is ever reset.

set -euo pipefail

# The one address allowed to SSH in. Override only if you administer from
# somewhere else, e.g.  sudo ADMIN_IP=192.168.83.5 ./ufw/vm2-api.sh
ADMIN_IP="${ADMIN_IP:-192.168.83.1}"
# The one address allowed to reach the API: VM1, which runs the reverse proxy.
WEB_IP="${WEB_IP:-192.168.83.10}"
SSH_PORT=22
API_PORT=8000

# --- pre-flight -------------------------------------------------------------

if [ "$(id -u)" -ne 0 ]; then
  echo "This script changes the firewall and must run as root:  sudo $0" >&2
  exit 1
fi

if ! command -v ufw >/dev/null 2>&1; then
  echo "ufw is not installed. Install it first:" >&2
  echo "  sudo apt-get update && sudo apt-get install -y ufw" >&2
  exit 1
fi

# Lock-out guard - see the matching comment in ufw/vm1-web.sh.
if [ -n "${SSH_CONNECTION:-}" ]; then
  ssh_client_ip="$(printf '%s\n' "$SSH_CONNECTION" | awk '{print $1}')"
  if [ "$ssh_client_ip" != "$ADMIN_IP" ]; then
    cat >&2 <<EOF
Refusing to continue: you are connected over SSH from $ssh_client_ip, but the only
address this script will allow on port $SSH_PORT is $ADMIN_IP. Enabling the firewall
now would end this session and lock you out.

Either run it from the VirtualBox console, or re-run allowing your own address:
  sudo ADMIN_IP=$ssh_client_ip $0
EOF
    exit 1
  fi
fi

echo "== VM2 (api) firewall: admin IP $ADMIN_IP, API open to $WEB_IP only =="
echo "   hostname: $(hostname)   (this must read bscs25083-api)"
echo

# --- 1. default policies ----------------------------------------------------
ufw default deny incoming
ufw default allow outgoing

# --- 2. SSH, before enabling ------------------------------------------------
ufw allow from "$ADMIN_IP" to any port "$SSH_PORT" proto tcp

# Remove a wide-open SSH rule if an earlier run or `ufw allow OpenSSH` added one.
ufw delete allow "$SSH_PORT"/tcp     >/dev/null 2>&1 || true
ufw delete allow "$SSH_PORT"         >/dev/null 2>&1 || true
ufw delete allow OpenSSH             >/dev/null 2>&1 || true

# --- 3. the one service this VM offers --------------------------------------
# Source-restricted to VM1. The client (192.168.83.1) is on the same subnet and
# could otherwise reach the API directly, bypassing TLS and the Nginx login rate
# limit; this rule is what makes "the client only ever talks to VM1" true at the
# network layer instead of only by convention.
ufw allow from "$WEB_IP" to any port "$API_PORT" proto tcp

# Remove a wide-open API rule left over from an earlier, less strict run.
ufw delete allow "$API_PORT"/tcp     >/dev/null 2>&1 || true
ufw delete allow "$API_PORT"         >/dev/null 2>&1 || true

# --- 4. NO rule for PostgreSQL ----------------------------------------------
# Nothing to do here on purpose. If a previous run added one, take it away again
# so the database is covered by the default-deny policy only.
ufw delete allow 5432/tcp            >/dev/null 2>&1 || true
ufw delete allow 5432                >/dev/null 2>&1 || true
ufw delete allow postgresql          >/dev/null 2>&1 || true

# --- 5. enable --------------------------------------------------------------
ufw --force enable

# --- 6. evidence ------------------------------------------------------------
echo
echo "----- ufw status verbose -----"
ufw status verbose
echo
echo "----- ufw status numbered -----"
ufw status numbered
echo
echo "Expected on VM2: default deny (incoming), allow (outgoing);"
echo "  22/tcp ALLOW IN $ADMIN_IP    $API_PORT/tcp ALLOW IN $WEB_IP"
echo "There must be NO line mentioning 5432, and no rule allowing Anywhere."

# A failed check here is a finding, not a crash: print it and exit non-zero so a
# wrong rule cannot be missed in a long terminal scroll.
if ufw status | grep -q '5432'; then
  echo "FAIL: a rule for 5432 exists. The database port must have no rule at all." >&2
  exit 1
fi
if ufw status | grep -E "^${API_PORT}(/tcp)?[[:space:]]+ALLOW[[:space:]]+Anywhere"; then
  echo "FAIL: port $API_PORT is open to Anywhere. It must be open to $WEB_IP only." >&2
  exit 1
fi
echo
echo "OK: port $API_PORT is restricted to $WEB_IP and there is no rule for 5432."
