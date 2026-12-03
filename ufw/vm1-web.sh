#!/usr/bin/env bash
#
# VM1 (bscs25083-web, 192.168.83.10) firewall - PDF Part 4 / Appendix B.5.
#
#   sudo ./ufw/vm1-web.sh
#
# What this VM must accept:
#   443/tcp  from anywhere          HTTPS (the only way a client reaches the app)
#   80/tcp   from anywhere          HTTP, which Nginx answers with a 301 to HTTPS
#   22/tcp   from 192.168.83.1 ONLY SSH administration from the host/Mac
#   everything else                 denied by the default policy
#
# Order matters (Appendix B.5): the SSH rule is added BEFORE `ufw enable`, so the
# default-deny policy never takes effect while port 22 is still unprotected. Keep
# the SSH session you are using open until the final status output looks right; if
# you lock yourself out, the fix is the VirtualBox console, not SSH.
#
# Safe to re-run: every ufw command below is idempotent, and nothing is ever reset
# (a `ufw reset` would drop the SSH rule and could lock you out mid-run).

set -euo pipefail

# The one address allowed to SSH in. Override only if you administer from
# somewhere else, e.g.  sudo ADMIN_IP=192.168.83.5 ./ufw/vm1-web.sh
ADMIN_IP="${ADMIN_IP:-192.168.83.1}"
SSH_PORT=22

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

# Lock-out guard. If this script is running over SSH from an address that the
# rules below do NOT allow, enabling the firewall would cut the session and lock
# you out of the VM. Refuse rather than do that.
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

echo "== VM1 (web) firewall: admin IP $ADMIN_IP =="
echo "   hostname: $(hostname)   (this must read bscs25083-web)"
echo

# --- 1. default policies ----------------------------------------------------
# Deny everything inbound that no rule below explicitly allows: the principle of
# least privilege, and the PDF's requirement for Part 4. Outbound stays open so
# the VM can still reach the apt mirrors through its NAT adapter.
ufw default deny incoming
ufw default allow outgoing

# --- 2. SSH, before enabling ------------------------------------------------
# Source-restricted: port 22 is open to one host, not to the whole subnet. From
# any other machine nmap will report it "filtered" (UFW drops the packet) rather
# than "closed" (nothing listening).
ufw allow from "$ADMIN_IP" to any port "$SSH_PORT" proto tcp

# Remove a wide-open SSH rule if an earlier run or `ufw allow OpenSSH` added one.
# Done AFTER the restricted rule exists, so there is never a moment with no SSH
# rule at all. `|| true` because ufw exits non-zero when the rule is not there.
ufw delete allow "$SSH_PORT"/tcp     >/dev/null 2>&1 || true
ufw delete allow "$SSH_PORT"         >/dev/null 2>&1 || true
ufw delete allow OpenSSH             >/dev/null 2>&1 || true

# --- 3. the services this VM actually offers --------------------------------
# From anywhere: this is the public face of the application. The client only ever
# talks to VM1, and only on these two ports.
ufw allow 443/tcp                    # HTTPS - the application
ufw allow 80/tcp                     # HTTP  - Nginx answers 301 -> https://

# --- 4. enable --------------------------------------------------------------
# --force skips the "may disrupt existing ssh connections" prompt, which is safe
# here because the SSH rule was added in step 2.
ufw --force enable

# --- 5. evidence ------------------------------------------------------------
# Both views are required by the PDF: "verbose" shows the default policies and
# the direction of each rule, "numbered" is the form you need to delete a rule.
echo
echo "----- ufw status verbose -----"
ufw status verbose
echo
echo "----- ufw status numbered -----"
ufw status numbered
echo
echo "Expected on VM1: default deny (incoming), allow (outgoing);"
echo "  22/tcp ALLOW IN $ADMIN_IP   443/tcp ALLOW IN Anywhere   80/tcp ALLOW IN Anywhere"
echo "There must be NO rule for 8000 or 5432 on this VM."
