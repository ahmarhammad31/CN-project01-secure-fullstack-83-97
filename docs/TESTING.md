# TESTING.md — every evidence command, Parts 2 to 6

Each command is tagged with the machine it runs on:

| Tag | Machine | Prompt your screenshot must show |
|---|---|---|
| **[HOST]** | the Mac — client *and* SSH admin, `192.168.83.1` | your normal Mac prompt |
| **[VM1]** | `bscs25083-web`, `192.168.83.10` | `lab@bscs25083-web` |
| **[VM2]** | `bscs25083-api`, `192.168.83.20` | `lab@bscs25083-api` |
| **[VM3]** | `bscs25083-docker`, `192.168.83.30` (Part 5 only) | `lab@bscs25083-docker` |

> **A screenshot without the hostname in the prompt is not marked.** If a command
> produces a lot of output, screenshot the command plus the part that matters,
> keeping the prompt line in frame.

Build the lab first with `docs/VM-RUNBOOK.md`. Placeholders `<ADMIN_PASSWORD>`,
`<DB_PASSWORD>` are never written out — type them, and never let one into a
screenshot or the report.

**Suggested evidence folder:** `docs/screenshots/partN-<topic>.png`.

---

# Part 2 — Network design and VM deployment

## 2.1 Addressing plan

**[VM1]** and **[VM2]**, one at a time:

```bash
hostname
ip -br link                 # interface names + MAC addresses
ip addr show
ip route
```

Fill the report table from this output:

| Hostname | IP / mask | Gateway | MAC address | Role |
|---|---|---|---|---|
| `bscs25083-web` | `192.168.83.10/24` | none (on-link) | *from `ip -br link`, the host-only NIC* | VM1: Nginx + frontend |
| `bscs25083-api` | `192.168.83.20/24` | none (on-link) | *from `ip -br link`, the host-only NIC* | VM2: backend API + database |
| `bscs25083-docker` | `192.168.83.30/24` | none (on-link) | *from `ip -br link`* | VM3: Docker host (Part 5) |

**What "good" looks like in `ip route` on either VM:**

```
default via 10.0.2.2 dev enp0s3 proto dhcp src 10.0.2.15 metric 100
10.0.2.0/24 dev enp0s3 proto kernel scope link src 10.0.2.15
192.168.83.0/24 dev enp0s8 proto kernel scope link src 192.168.83.10
```

Exactly one `default via`, on the **NAT** adapter. The lab adapter contributes
only the connected `/24` route — that is the "none (on-link)" in the table.

### Ping both ways, then read the ARP cache

Ping first. `ip neigh` reads the ARP cache, and the cache is empty until
something has actually been sent — an empty table is not evidence.

**[VM1]:**
```bash
ping -c 3 192.168.83.20      # to VM2
ping -c 3 192.168.83.1       # to the host
ip neigh
```

**[VM2]:**
```bash
ping -c 3 192.168.83.10      # to VM1
ping -c 3 192.168.83.1       # to the host
ip neigh
```

**[HOST]:**
```bash
ping -c 3 192.168.83.10
ping -c 3 192.168.83.20
arp -an | grep 192.168.83    # macOS equivalent of ip neigh
```

**Expected:** `0% packet loss` everywhere; `ip neigh` lists each peer with a MAC
and `REACHABLE` or `STALE`.

### Answers to write (PDF 2.1)

- **Network address, broadcast address, usable hosts of `192.168.83.0/24`?**
  Network `192.168.83.0`, broadcast `192.168.83.255`, mask `255.255.255.0`,
  usable `192.168.83.1`–`192.168.83.254` = **254 hosts**.
- **When VM1 sends a packet to VM2, how does it choose between delivering
  directly and using the default gateway?** It does a longest-prefix-match
  lookup in its routing table. `192.168.83.20` falls inside the connected
  `192.168.83.0/24` route on `enp0s8`, which is more specific than `0.0.0.0/0`,
  so the packet is delivered **on-link**: VM1 ARPs for VM2's MAC (visible in
  `ip neigh`) and puts the frame straight on the wire. Only a destination
  matching no more specific route falls through to the default route on the NAT
  adapter. Show `ip route` and `ip neigh` side by side as the evidence.

## 2.2 Name resolution

**[VM1]:**
```bash
grep api.lab.local /etc/hosts
getent hosts api.lab.local
grep '^hosts:' /etc/nsswitch.conf
curl -s http://api.lab.local:8000/api/v1/health      # by NAME, from VM1
```

**Expected:**
```
192.168.83.20 api.lab.local
192.168.83.20   api.lab.local
hosts:          files dns
{"success":true,"data":{"status":"ok","hostname":"bscs25083-api","ip":"192.168.83.20","database":true}}
```

**[VM1]** — show Nginx proxies to the *name*, not an address:
```bash
grep proxy_pass /etc/nginx/sites-available/lab
```
**Expected:** two lines, both `proxy_pass http://api.lab.local:8000;`

### Answer to write (PDF 2.2)

- **In what order does Linux look names up, and what changes with a DNS
  server?** `/etc/nsswitch.conf` has `hosts: files dns`, so the resolver reads
  `/etc/hosts` **first** and only queries DNS if there is no match. With a real
  DNS server we would delete the `/etc/hosts` line, add an A record for
  `api.lab.local` on the server, and point the VMs at it (`nameservers:` in
  netplan or DHCP). Nginx would not change at all — that is the point of
  proxying to a name. The trade-off: one place to edit instead of one file per
  host, at the cost of a new dependency whose failure breaks name resolution
  everywhere.

## 2.3 Services and listening sockets

**[VM1]:**
```bash
sudo ss -tulnp
sudo ss -tulnp | grep -E ':(80|443)'
```
**Expected:** `nginx` on `0.0.0.0:80` and `0.0.0.0:443`.

**[VM2]:**
```bash
sudo ss -tulnp
sudo ss -tulnp | grep 8000      # expect 192.168.83.20:8000
sudo ss -tulnp | grep 5432      # expect 127.0.0.1:5432
sudo systemctl status lab-api --no-pager
sudo systemctl is-enabled lab-api
```

**Expected — the single most important line of Part 2:**
```
tcp   LISTEN 0  511   192.168.83.20:8000   0.0.0.0:*   users:(("node",pid=...))
tcp   LISTEN 0  244     127.0.0.1:5432     0.0.0.0:*   users:(("postgres",pid=...))
```

**[VM2]** — the database refuses the network even without a firewall:
```bash
sudo grep -E '^\s*listen_addresses' /etc/postgresql/*/main/postgresql.conf
sudo grep -E '^\s*host' /etc/postgresql/*/main/pg_hba.conf
```
**Expected:** `listen_addresses = '127.0.0.1'` and **exactly one** TCP rule:
`host donorlab lab_app 127.0.0.1/32 scram-sha-256`

**[VM1]** — prove VM1 cannot reach the database (run this *before* Part 4, so the
result is about the bind address rather than the firewall):
```bash
nc -vz 192.168.83.20 5432     # must fail: "Connection refused"
```

### Answer to write (PDF 2.3)

- **Difference between listening on `127.0.0.1`, on `0.0.0.0` and on a specific
  IP — which did you choose and why?**
  `127.0.0.1` binds the loopback interface only: packets from the network can
  never reach the socket, because no other interface has it. `0.0.0.0` binds
  every interface, present and future. A specific IP binds exactly one
  interface.
  **Database → `127.0.0.1`:** only the backend, on the same machine, has any
  business talking to it.
  **API → `192.168.83.20`:** it must be reachable from VM1 over the lab network,
  but binding `0.0.0.0` would also expose it on the NAT adapter.
  **Nginx → `0.0.0.0`:** it is the public face; any client address must reach it.
  Evidence: the `ss -tulnp` output above.

---

# Part 3 — HTTPS and TLS

## 3.1 The certificate

**[VM1]:**
```bash
sudo openssl x509 -in /etc/ssl/lab/web.crt -noout -subject -issuer -dates -ext subjectAltName
sudo ls -l /etc/ssl/lab/
```
**Expected:**
```
subject=CN=bscs25083-web
issuer=CN=bscs25083-web
notBefore=...  notAfter=... (one year later)
X509v3 Subject Alternative Name:
    DNS:bscs25083-web, IP Address:192.168.83.10
-rw-r--r-- ... web.crt
-rw------- ... web.key      <- mode 600: the private key is readable by root only
```

## 3.2 The handshake

**[HOST]:**
```bash
curl -vk https://192.168.83.10/api/v1/health
```
In the verbose output, screenshot these lines:
```
* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384
* Server certificate:
*  subject: CN=bscs25083-web
*  issuer: CN=bscs25083-web
*  SSL certificate verify result: self signed certificate (18), continuing anyway.
```
That last line is what `-k` is doing: the handshake succeeded and the data is
encrypted, but the *identity* was not verified by anyone.

```bash
openssl s_client -connect 192.168.83.10:443 -servername bscs25083-web </dev/null 2>/dev/null \
  | grep -E 'Protocol|Cipher|subject=|issuer='

echo | openssl s_client -connect 192.168.83.10:443 2>/dev/null | openssl x509 -noout -dates -ext subjectAltName
```

**Prove the old protocols are refused** (`ssl_protocols TLSv1.2 TLSv1.3;`):
```bash
openssl s_client -connect 192.168.83.10:443 -tls1_2 </dev/null 2>&1 | grep -E 'Protocol|Cipher'   # works
openssl s_client -connect 192.168.83.10:443 -tls1_1 </dev/null 2>&1 | tail -5                     # fails
```
If your local OpenSSL 3.x answers `-tls1_1` with "unknown option" rather than a
handshake failure, that is your *client* refusing — say so in the report and use
`nmap --script ssl-enum-ciphers -p 443 192.168.83.10` instead, which lists every
version the **server** accepts.

## 3.3 Trusted, without `-k`

**[HOST]:**
```bash
grep bscs25083-web /etc/hosts        # must map 192.168.83.10
curl -v --cacert ~/web.crt https://bscs25083-web/api/v1/health
```
**Expected:** `SSL certificate verify ok.` and the health JSON. No `-k`.

Then show both failure modes, which is what proves the name check is real:
```bash
curl --cacert ~/web.crt https://192.168.83.10/api/v1/health   # FAILS: IP vs CN/SAN name
curl https://bscs25083-web/api/v1/health                      # FAILS: unknown issuer
```

## 3.4 Port 80 redirects

**[HOST]:**
```bash
curl -I http://192.168.83.10/
curl -ksI http://192.168.83.10/donors | head -3
```
**Expected:** `HTTP/1.1 301 Moved Permanently` and
`Location: https://192.168.83.10/donors`.

We chose **redirect rather than close** so a user who types `http://` still
reaches the site instead of a connection error; the redirect is permanent so
browsers stop asking. State this choice in the report.

## 3.5 Login, cookie flags and the JWT

**[HOST]** — log in and keep the cookie jar:
```bash
curl -vk -c /tmp/jar -X POST https://192.168.83.10/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@lab.local","password":"<ADMIN_PASSWORD>"}' -i | grep -i 'set-cookie'
```
**Expected — screenshot this line:**
```
Set-Cookie: token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...; Max-Age=900; Path=/; Expires=...; HttpOnly; Secure; SameSite=Strict
```
Four flags to point at: **HttpOnly** (JavaScript cannot read it, so an XSS bug
cannot steal the session), **Secure** (never sent over plain HTTP), **SameSite=Strict**
(not attached to cross-site requests, which blocks CSRF), **Max-Age=900**
(15 minutes — there is no revocation list, so a stolen token expires on its own).

Also show it in the browser: DevTools → Application → Cookies → `token`, with
the HttpOnly and Secure columns ticked, and `document.cookie` in the Console
returning a string **without** `token` in it.

### Decode the JWT

**[HOST]** — paste this helper, then decode (a JWT is base64url, which needs the
alphabet swapped and the padding restored):

```bash
jwt_decode() {
  local part
  for part in 1 2; do
    printf '%s' "$1" | cut -d. -f"$part" | tr '_-' '/+' \
      | awk '{ r = length($0) % 4; if (r == 2) print $0 "=="; else if (r == 3) print $0 "="; else print $0 }' \
      | openssl base64 -d -A
    echo
  done
}

TOKEN=$(awk '$6 == "token" { print $7 }' /tmp/jar)
jwt_decode "$TOKEN"
```

**Expected:**
```
{"alg":"HS256","typ":"JWT"}
{"sub":1,"role":"admin","iat":1764...,"exp":1764...}
```

`exp - iat` must be `900`. Check with:
```bash
jwt_decode "$TOKEN" | tail -1 | tr ',' '\n' | grep -E 'iat|exp'
```

**The sentence the PDF wants:** a signed token is **not** an encrypted one.
Anyone holding it can read `sub` and `role` — you just did, with no key. The
HMAC signature only proves it has not been *changed* since the server issued it.
That is exactly why the token carries a user id and a role but never a password,
a phone number or anything else private, and why it travels inside a `Secure`
cookie over TLS.

**Prove tampering is caught:**
```bash
BAD="${TOKEN%.*}.AAAAinvalidsignatureAAAA"
curl -ks -o /dev/null -w '%{http_code}\n' -H "Cookie: token=$BAD" https://192.168.83.10/api/v1/auth/me
```
**Expected:** `401`. The payload decodes fine; the signature does not verify.

## 3.6 Status codes and roles

**[HOST]** — the matrix for the report (admin jar from 3.5, plus a normal user):

```bash
# register a normal user and log in as them
curl -ks -o /dev/null -w 'register: %{http_code}\n' -X POST https://192.168.83.10/api/v1/auth/register \
  -H 'Content-Type: application/json' -d '{"name":"Test User","email":"user@lab.local","password":"userpass1"}'
curl -ks -c /tmp/jar-user -o /dev/null -w 'login:    %{http_code}\n' -X POST https://192.168.83.10/api/v1/auth/login \
  -H 'Content-Type: application/json' -d '{"email":"user@lab.local","password":"userpass1"}'

echo "--- anonymous ---"
curl -ks -o /dev/null -w 'me:          %{http_code}  (expect 401)\n' https://192.168.83.10/api/v1/auth/me
curl -ks -o /dev/null -w 'admin/stats: %{http_code}  (expect 401)\n' https://192.168.83.10/api/v1/admin/stats

echo "--- as user ---"
curl -ks -b /tmp/jar-user -o /dev/null -w 'me:          %{http_code}  (expect 200)\n' https://192.168.83.10/api/v1/auth/me
curl -ks -b /tmp/jar-user -o /dev/null -w 'admin/stats: %{http_code}  (expect 403)\n' https://192.168.83.10/api/v1/admin/stats

echo "--- as admin ---"
curl -ks -b /tmp/jar -o /dev/null -w 'admin/stats: %{http_code}  (expect 200)\n' https://192.168.83.10/api/v1/admin/stats
curl -ks -b /tmp/jar -o /dev/null -w 'no-such-route: %{http_code}  (expect 404)\n' https://192.168.83.10/api/v1/nope
```

**The comparison the PDF asks for — an application block vs a firewall block,
same target:**
```bash
curl -s  -o /dev/null -w 'app block (403), fast: %{http_code} in %{time_total}s\n' \
  -b /tmp/jar-user -k https://192.168.83.10/api/v1/admin/stats
time nc -vz 192.168.83.20 8000        # firewall block (after Part 4): hangs, then times out
```
A 403 is an **answer**: the TCP connection succeeded, TLS completed, the server
replied in milliseconds with a JSON body saying "not permitted". A firewall DROP
is **silence**: no reply at all, so the client waits for its own timeout. A
REJECT would be a third case — an immediate ICMP error, so it fails fast like
the 403 but carries no application meaning.

## 3.7 Login rate limiting (the 429 comes from Nginx)

**[HOST]:**
```bash
for i in $(seq 1 10); do
  curl -sk -o /dev/null -w "%{http_code}\n" -X POST https://192.168.83.10/api/v1/auth/login \
    -H 'Content-Type: application/json' \
    -d '{"email":"nobody@lab.local","password":"wrongpass1"}'
done
```
**Expected:** roughly `401 401 401 401 429 429 429 429 429 429` — `rate=5r/m`
with `burst=3 nodelay` lets about four through at once, then rejects.

**[VM1]** — the matching log lines:
```bash
sudo grep 'limiting requests' /var/log/nginx/error.log | tail -5
sudo tail -10 /var/log/nginx/access.log
```
**Expected:** `limiting requests, excess: ... by zone "login", client: 192.168.83.1`

Wait a minute and the limit refills. Note for the report that the 429 is produced
by **Nginx**, before the request ever reaches the API — the backend has no
rate-limiting code, and `limit_req_status 429;` is what stops Nginx using its
default 503.

## 3.8 Encryption at rest (the database row vs the API response)

**[VM2]** — what is actually stored:
```bash
sudo -u postgres psql -d donorlab -c \
  "SELECT id, email, left(password_hash, 7) AS hash_prefix, length(password_hash) AS len, role FROM users;"
sudo -u postgres psql -d donorlab -c \
  "SELECT id, full_name, city, left(phone_enc, 48) AS phone_enc_start FROM donors LIMIT 5;"
```
**Expected:** every `hash_prefix` starts `$2b$12$` (bcrypt, cost 12) and every
`phone_enc` starts `v1:` followed by base64 — **no phone number in clear text
anywhere**.

**[HOST]** — the same record through the API:
```bash
curl -ks -b /tmp/jar https://192.168.83.10/api/v1/donors | head -c 400; echo
```
**Expected:** the real phone number, decrypted by the backend on read.

Put the two screenshots next to each other in the report: that pairing *is* the
encryption evidence. Mention that AES-256-GCM is **authenticated** — a tampered
ciphertext fails to decrypt rather than returning garbage — and that a fresh
random 12-byte IV per encryption is why saving the same phone twice produces two
different ciphertexts.

### Answers to write (PDF Part 3)

- **Which TLS version and cipher suite, and the certificate's subject, issuer
  and validity?** Read them off the `curl -vk` / `openssl s_client` output above.
- **Why does the browser warn, and what does a CA add?** The certificate is
  signed by its own key — subject and issuer are the same string — so nothing
  outside the connection vouches for it. A CA is a third party the browser
  already trusts; it verifies you control the name before signing, so the chain
  ends at a root in the trust store. Our `--cacert web.crt` manually does what
  the trust store does automatically. A CA cannot issue for `bscs25083-web`,
  which is not a public name, which is why a private lab uses self-signed.
- **The VM1→VM2 hop is plain HTTP. What can an attacker on that network see or
  change, and why does `Secure` still work?** Anyone able to capture on
  `192.168.83.0/24` (or who gets onto VM1 or VM2) sees the full request and
  response in clear: the JWT in the `Cookie` header, the decrypted phone numbers
  in responses, and could alter either in flight. `Secure` still "works" because
  it is a rule for the **browser**: the browser talks only to VM1 over HTTPS, so
  it never sends the cookie in the clear. The flag says nothing about what
  happens after Nginx terminates TLS. Protect that hop by running the API over
  TLS too and using `proxy_pass https://...` with certificate verification (the
  optional bonus), by putting the two tiers on a network nobody else is on, or
  by an IPsec/WireGuard tunnel. Show it with `sudo tcpdump -i enp0s8 -A 'tcp port 8000'`
  on VM2 while logging in: the JWT is readable.

---

# Part 4 — Firewall

## 4.1 Before enabling UFW

**[HOST]** — capture this *before* running either script. You cannot go back.

```bash
nmap -Pn -p 22,80,443,8000,3306,5432 192.168.83.10
nmap -Pn -p 22,80,443,8000,3306,5432 192.168.83.20
```

**Expected before:** `open` for 22/80/443 on VM1 and 22/8000 on VM2; everything
else **`closed`** — the packet reached the machine and the kernel answered
"nothing is listening". Note 5432 is already `closed` on VM2 even with no
firewall, because PostgreSQL is bound to `127.0.0.1`.

## 4.2 Enable, VM2 first

**[VM2]:**
```bash
cd ~/lab && sudo ./ufw/vm2-api.sh
```
**[VM1]:**
```bash
cd ~/lab && sudo ./ufw/vm1-web.sh
```

Both scripts print `ufw status verbose` and `ufw status numbered` when they
finish. They refuse to run if your SSH session comes from an address the rules
would not allow, so they cannot lock you out by surprise.

## 4.3 Submission evidence

**[VM1]** and **[VM2]**:
```bash
sudo ufw status verbose
sudo ufw status numbered
```

Save both to files for the ZIP:
```bash
sudo ufw status verbose  > ~/ufw-$(hostname)-verbose.txt
sudo ufw status numbered > ~/ufw-$(hostname)-numbered.txt
```
**[HOST]:**
```bash
scp lab@192.168.83.10:~/ufw-*.txt ufw/
scp lab@192.168.83.20:~/ufw-*.txt ufw/
```

**Expected VM1:** default `deny (incoming)`, `allow (outgoing)`;
`22/tcp ALLOW IN 192.168.83.1`, `443/tcp ALLOW IN Anywhere`, `80/tcp ALLOW IN Anywhere`.
**Expected VM2:** `22/tcp ALLOW IN 192.168.83.1`, `8000/tcp ALLOW IN 192.168.83.10`,
and **no line mentioning 5432 at all**.

### The rule table for the report (PDF Part 4)

| Server | Port | Allowed source | Purpose |
|---|---|---|---|
| VM1 (web) | 443/tcp | Anywhere | HTTPS |
| VM1 (web) | 80/tcp | Anywhere | HTTP → HTTPS redirect (301) |
| VM1 (web) | 22/tcp | `192.168.83.1` only | SSH administration |
| VM2 (api) | 8000/tcp | `192.168.83.10` only | API access from Nginx on VM1 |
| VM2 (api) | 22/tcp | `192.168.83.1` only | SSH administration |
| VM2 (api) | 5432/tcp | **nobody — no rule** | Database is local to VM2, never opened |

## 4.4 After enabling UFW — the test table

**[HOST]:**
```bash
nmap -Pn -p 22,80,443,8000,3306,5432 192.168.83.10
nmap -Pn -p 22,80,443,8000,3306,5432 192.168.83.20

curl -k  -o /dev/null -w 'HTTPS to VM1:        %{http_code}\n' https://192.168.83.10/api/v1/health
curl -sS -o /dev/null -w 'API direct from host: %{http_code}\n' --max-time 5 http://192.168.83.20:8000/api/v1/health || echo "API direct from host: BLOCKED (timeout) <- correct"
nc -vz -w 5 192.168.83.20 8000   || echo "  -> blocked, correct"
nc -vz -w 5 192.168.83.20 5432   || echo "  -> blocked, correct"
nc -vz -w 5 192.168.83.10 8080   || echo "  -> blocked, correct"
```

**[VM1]** — the one machine that *is* allowed through:
```bash
curl -s http://api.lab.local:8000/api/v1/health      # must still work
nc -vz 192.168.83.20 5432 || echo "  -> VM1 cannot reach the database, correct"
```

**[VM2]** — the backend's own loopback path:
```bash
pg_isready -h 127.0.0.1 -p 5432
psql "host=127.0.0.1 dbname=donorlab user=lab_app" -c '\dt'   # prompts for the password
```

Fill in the PDF's table:

| Test | From | To | Expected | Observed |
|---|---|---|---|---|
| HTTPS request | Client (HOST) | VM1:443 | Allowed | |
| API connection | Client (HOST) | VM2:8000 | Blocked | |
| API connection | VM1 | VM2:8000 | Allowed | |
| Database connection | Client (HOST) | VM2:5432 | Not reachable | |
| Database connection | VM1 | VM2:5432 | Not reachable | |
| Database connection | VM2 (backend) | 127.0.0.1:5432 | Allowed | |
| Any other port, e.g. `nc -vz <ip> 8080` | Client (HOST) | VM1:8080 | Blocked | |

> Port 22 shows as `open` from the HOST because the host *is* the admin IP. To
> show it `filtered`, scan from a machine that is not `192.168.83.1` — VM3 once
> it exists, or VM1 scanning VM2:
> **[VM1]** `nmap -Pn -p 22,8000,5432 192.168.83.20` → 8000 open, 22 filtered.

### Answers to write (PDF Part 4)

- **`ufw deny` (DROP) vs `ufw reject`, and how each looks to nmap.** `deny`
  silently discards the packet, so the sender gets nothing and waits for a
  timeout — nmap calls that **`filtered`**. `reject` sends back an ICMP
  port-unreachable (or a TCP RST), so the sender fails immediately — nmap calls
  that **`closed`**, the same as an unfirewalled port with nothing listening.
  DROP is the default because it gives a scanner no information and costs an
  attacker time; REJECT is friendlier to legitimate clients on an internal
  network.
- **UFW is stateful — why no rule for the reply packets?** `conntrack` tracks
  each connection. Once a packet is accepted, the flow is `ESTABLISHED` and
  UFW's built-in `ufw-before-input` chain accepts `ESTABLISHED,RELATED` traffic
  before any of our rules are consulted. Replies to connections the VM itself
  opened (apt, npm) come back the same way — which is why `default allow
  outgoing` does not need matching inbound rules.
- **Why does the order of rules matter?** Rules are evaluated top to bottom and
  the **first match wins**, so a broad `deny` placed above a specific `allow`
  makes the allow dead. The order in Appendix B.5 also matters for a second
  reason: the SSH rule is added *before* `ufw enable`, so default-deny never
  takes effect while port 22 is still unprotected. Get that wrong over SSH and
  you need the VM console to recover.
- **VM1 and VM2 are on the same subnet, yet VM1 cannot reach the database. Why
  keep both protections?** Defence in depth. The bind address (`listen_addresses
  = '127.0.0.1'`) means the socket does not exist on the lab interface; the
  firewall means the packet is dropped before any socket is consulted. Either
  alone would stop VM1 today, but each covers the other's failure: a future
  change to `postgresql.conf` is caught by the firewall, and a mistaken
  `ufw allow 5432` is caught by the bind address. Least privilege: nothing is
  open that does not have to be.

---

# Part 5 — Docker (VM3)

Build `bscs25083-docker` at `192.168.83.30` the same way as VM1/VM2 (runbook
steps 2–5), install Docker **Engine** (not Desktop), then follow
`docker/README.md`. **Do not enable UFW on VM3** — Docker publishes ports with
its own iptables rules that bypass UFW, which is one of the comparisons below.

## 5.1 Deploy

**[VM3]:**
```bash
cd ~/lab/docker
cp .env.example .env && sudoedit .env          # replace every <...> value
../deploy/scripts/gen-cert.sh bscs25083-docker 192.168.83.30 ./certs
docker compose up -d --build
docker compose ps
```
**Expected:** `lab-db` and `lab-api` healthy, `lab-web` running, and in the PORTS
column **only** `lab-web` shows `0.0.0.0:443->443/tcp`.

```bash
docker compose exec -e ADMIN_EMAIL=admin@lab.local -e ADMIN_PASSWORD='<ADMIN_PASSWORD>' api node scripts/seed-admin.js
```

## 5.2 Inspect the network (PDF 5.2 — show and explain each)

**[VM3]:**
```bash
docker network ls
docker network inspect lab-net          # subnet, gateway, each container's IP
docker exec lab-web getent hosts api    # name resolution by service name
docker exec lab-web getent hosts db
ip addr show                            # find the bridge, br-xxxxxxxx
sudo iptables -t nat -L -n -v           # DOCKER chain: DNAT for 443 only
docker compose ps
docker inspect lab-api --format '{{json .NetworkSettings.Networks}}'
```

What each one shows:
- `docker network inspect lab-net` — a private subnet Docker invented (typically
  `172.x.0.0/16`) with the bridge as its gateway. Nothing on `192.168.83.0/24`
  knows this subnet exists.
- `getent hosts api` — resolves to a `172.x` address. On a **user-defined**
  bridge Docker runs an embedded DNS server at `127.0.0.11` that resolves
  service names; the legacy default bridge has no such DNS, only the deprecated
  `--link`. This is why the compose file names the network explicitly.
- `iptables -t nat` — a `DNAT` rule in the `DOCKER` chain rewriting the
  destination of packets arriving on `:443` to the web container's address.
  That is "port publishing": NAT on the host, created by Docker, **not** UFW.

## 5.3 Prove the isolation

**[VM3]:**
```bash
curl -k https://localhost/api/v1/health      # database must be true
curl -k -I http://localhost                  # nothing on 80: connection refused is correct
ss -tulnp | grep -E ':(443|8000|5432)'       # only 443 on the host
```
**[HOST]** — from another machine on the lab network:
```bash
nmap -Pn -p 80,443,8000,5432 192.168.83.30   # only 443 open
nc -vz 192.168.83.30 8000 || echo "  -> api not published, correct"
nc -vz 192.168.83.30 5432 || echo "  -> db not published, correct"
scp lab@192.168.83.30:~/lab/docker/certs/web.crt ~/docker-web.crt    # certificate only
echo "192.168.83.30 bscs25083-docker" | sudo tee -a /etc/hosts
curl --cacert ~/docker-web.crt https://bscs25083-docker/api/v1/health
```

Repeat the Part 1 tests against the Docker deployment: login cookie flags, the
401/403 matrix (3.6) and the rate limit (3.7), substituting
`https://192.168.83.30`.

## 5.4 Comparison table (PDF 5.3 — a sentence per cell)

| Aspect | Two VMs (Parts 2–4) | Docker containers (Part 5) |
|---|---|---|
| IP assignment | Static, written by hand in netplan on a host-only `/24`; each VM has a NAT adapter as well. | Docker's IPAM hands out addresses on a private bridge subnet it creates; containers never appear on `192.168.83.0/24`. |
| Name resolution | A line in `/etc/hosts` on VM1 maps `api.lab.local`; `nsswitch.conf` puts `files` before `dns`. | Docker's embedded DNS at `127.0.0.11` resolves **service names** on a user-defined network; `proxy_pass http://api:8000`. |
| Isolation / firewalling | UFW on each VM, default deny, source-restricted rules; plus the database bound to loopback. | No UFW (its rules are bypassed). Isolation comes from the network namespace: `api` and `db` are simply not published, so there is no path from outside. |
| How a port is exposed | A process binds an address; the firewall decides who may reach it. | `ports: "443:443"` makes Docker write a `DNAT` rule in the `DOCKER` nat chain. `expose:` publishes nothing — it is documentation. |
| Start-up time and resources | Minutes to boot; a full kernel and OS per VM (1–2 GB RAM each). | Seconds; containers share the host kernel, tens of MB each. |

### Answers to write (PDF Part 5)

- **Why can containers reach each other by name on a user-defined network but
  not on the default bridge?** A user-defined network gets Docker's embedded DNS
  resolver (`127.0.0.11` inside each container), which maps container and
  service names to current IPs and follows them when a container restarts. The
  default `bridge` network has no such resolver — historically you needed
  `--link`, now deprecated. Evidence: `docker exec lab-web getent hosts api`.
- **What does NAT (port publishing) do to a packet arriving on the host's port
  443?** A `DNAT` rule in the `DOCKER` chain of the nat table rewrites the
  destination address and port to the container's address on the bridge (e.g.
  `172.18.0.4:443`) before routing; `conntrack` remembers the translation so the
  reply is rewritten back to the host's address on the way out. The client never
  learns the container's address. Evidence: `sudo iptables -t nat -L -n -v`.

---

# Part 6 — Break and fix

Each partner injects **three** faults, one at a time, while the other is not
looking and without saying which. **Inject from the VM console, never over SSH**
— several of these cut your own session. No fault may be used twice by the same
partner.

## The diagnosis order (work up the layers)

| Layer | Question | Commands |
|---|---|---|
| 1. Link / IP | Does the machine have the right address, and is the peer reachable? | `ip -br addr`, `ip route`, `ip neigh`, `ping` |
| 2. Transport | Is anything listening, and can I open a TCP connection? | `ss -tulnp`, `nc -vz`, `nmap -Pn -p ...` |
| 3. Name | Does the name resolve to the right address? | `getent hosts api.lab.local`, `grep /etc/hosts` |
| 4. Application | What does the service itself say? | `curl -v`, `/api/v1/health`, `journalctl -u lab-api -n 50`, `/var/log/nginx/error.log` |
| 5. Policy | Is a firewall or auth rule in the way? | `ufw status numbered`, status code 401/403 vs timeout |

`/api/v1/health` is the fastest single probe: if it answers at all, layers 1–4
are fine as far as the API; if it answers with `"database": false`, the fault is
between the API and PostgreSQL.

## Faults to choose from (PDF list)

1. Backend bound to `127.0.0.1` instead of VM2's IP.
2. Database user created for the wrong host, or a wrong database password
   (`/health` then reports the database unreachable).
3. Wrong subnet mask on the lab adapter of one VM (e.g. `/30` instead of `/24`).
4. Firewall rule with the wrong source IP, or a deny rule placed before an allow.
5. Certificate CN/SAN does not match the host name (visible when `curl` is run
   without `-k`).
6. Wrong port in `proxy_pass`, or the backend service stopped.
7. Application layer: login rate limit set too strict, or the backend
   `JWT_SECRET` changed so existing tokens are rejected with 401.

## Table template (one row per fault — six rows total)

| # | Fault | Symptom | Tool used | Root cause | Fix |
|---|---|---|---|---|---|
| 1 | | | | | |
| 2 | | | | | |
| 3 | | | | | |
| 4 | | | | | |
| 5 | | | | | |
| 6 | | | | | |

**Worked example of the detail level expected:**

| # | Fault | Symptom | Tool used | Root cause | Fix |
|---|---|---|---|---|---|
| 0 | `BIND_HOST` changed to `127.0.0.1` on VM2 | Browser shows 502 Bad Gateway from VM1; `/health` from the host times out | `curl -v` (502), then `[VM1] nc -vz 192.168.83.20 8000` (refused), then `[VM2] ss -tulnp \| grep 8000` showed `127.0.0.1:8000` | Service was listening on loopback, so VM1's connection was refused at VM2's kernel; Nginx turns an unreachable upstream into a 502 | Set `BIND_HOST=192.168.83.20` in `/etc/lab-api/env`, `systemctl restart lab-api`, re-check `ss -tulnp` |

**Also record, per the PDF:**

| Fault | Injected by | Fixed by | Time to fix | Order of tools used |
|---|---|---|---|---|
| | | | | |

## Restoring after each fault

```bash
[VM2] sudo systemctl restart lab-api        # after an env or service fault
[VM2] sudo ./deploy/scripts/setup-db-vm2.sh # after a database/role fault
[VM1] sudo nginx -t && sudo systemctl reload nginx
[VM1 or VM2] sudo netplan try               # after a netplan fault (console!)
[VM1 or VM2] sudo ./ufw/vm1-web.sh          # after a firewall fault
```

Take a VirtualBox snapshot of both VMs **before** starting Part 6. It turns a
half-hour recovery into thirty seconds.

---

# Evidence checklist before writing the report

- [ ] 2.1 `ip addr`, `ip route`, `ip neigh` from **both** VMs, with hostnames in the prompt
- [ ] 2.1 ping in **both** directions, plus host → each VM
- [ ] 2.1 addressing table filled in, including MAC addresses
- [ ] 2.2 `/etc/hosts` + `getent hosts api.lab.local` on VM1; `proxy_pass` uses the name
- [ ] 2.3 `ss -tulnp` from both VMs — `192.168.83.20:8000` and `127.0.0.1:5432`
- [ ] 2.3 `systemctl status lab-api` + `is-enabled`, surviving a reboot
- [ ] 3 certificate subject/issuer/dates/SAN; key is mode 600
- [ ] 3 `curl -vk` showing TLS version + cipher; `openssl s_client`
- [ ] 3 `curl --cacert web.crt https://bscs25083-web/...` with **no** `-k`
- [ ] 3 port 80 → 301
- [ ] 3 `Set-Cookie` with HttpOnly, Secure, SameSite=Strict, Max-Age=900
- [ ] 3 JWT header + claims decoded, plus the "signed ≠ encrypted" sentence
- [ ] 3 401 / 403 / 404 matrix, and the 403-vs-firewall-timeout comparison
- [ ] 3 rate limit: 401s then 429s, plus the Nginx `limiting requests` log line
- [ ] 3 database row (bcrypt `$2b$12$`, `phone_enc` starting `v1:`) next to the API's decrypted response
- [ ] 4 `nmap` **before** enabling UFW (closed) and **after** (filtered)
- [ ] 4 `ufw status verbose` **and** `numbered` from both VMs, saved into `ufw/`
- [ ] 4 firewall test table completed
- [ ] 5 `docker network ls` / `inspect lab-net` / `getent hosts` / `iptables -t nat`
- [ ] 5 only 443 published; `nc`/`nmap` from another machine proving 8000 and 5432 are not
- [ ] 5 comparison table completed
- [ ] 6 six faults, both tables completed, with who injected / who fixed / time / tool order
- [ ] Every screenshot shows a hostname in the prompt
- [ ] No real secret anywhere in the report, the screenshots or the ZIP
