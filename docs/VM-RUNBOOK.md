# VM Runbook — build the lab from nothing

This is the build order for Parts 2, 3 and 4 of the project. Follow it top to
bottom. You do not need to have read anything else first.

Every step has the same shape:

> **Run on:** which machine
> **Prompt must show:** what the shell prompt has to say before you type anything
> — the commands —
> **Checkpoint:** what you must see before moving on

If a checkpoint fails, stop there. Do not continue and hope. Each step ends with
a short "if it went wrong" note.

> **Screenshots.** The marking scheme rejects any screenshot that does not show
> the hostname in the prompt. Every checkpoint below is a screenshot candidate;
> make sure the prompt is in frame.

---

## 0. The plan on one page

| Machine | Hostname | Lab IP | Role |
|---|---|---|---|
| Host (the Mac) | — | `192.168.83.1` | Client (browser, `curl`, `nmap`) **and** SSH admin station |
| VM1 | `bscs25083-web` | `192.168.83.10` | Nginx + the built React frontend, TLS |
| VM2 | `bscs25083-api` | `192.168.83.20` | Express API + PostgreSQL (loopback only) |
| VM3 | `bscs25083-docker` | `192.168.83.30` | Part 5 only — **not in this runbook**, see `docker/README.md` |

```
Host 192.168.83.1 --HTTPS 443--> VM1 (Nginx) --HTTP 8000 to api.lab.local--> VM2 (API) --127.0.0.1:5432--> PostgreSQL
```

The lab network is `192.168.83.0/24`, a VirtualBox **host-only** network with
**no gateway** and **no DHCP**. Every VM also gets a second, NAT adapter purely
so `apt` and `npm` can reach the internet.

Order matters, and this is why:

1. network first — nothing else can be tested without it;
2. VM2's database, then VM2's API — the API refuses to start without the database;
3. VM1's certificate, then Nginx, then the frontend — Nginx will not start with a
   missing certificate file;
4. **firewalls last** — a firewall enabled before the services work turns every
   debugging session into a guessing game.

**Total time:** roughly 2 hours, most of it the two Ubuntu installs.

---

## 1. Host-only network on the host

> **Run on:** the host (Mac), in Terminal
> **Prompt must show:** your normal Mac prompt — no VM exists yet

**1a. Check the lab subnet does not clash with a real network you are on.**

```bash
netstat -rn | grep -E '192\.168\.83|^Destination'
```

**Checkpoint:** no route mentioning `192.168.83`. If one appears, the subnet is
taken — tell the team and use `192.168.183.0/24` everywhere instead (the PDF
allows this), then change the IPs in every file before continuing.

**1b. Allow VirtualBox to use this range.** VirtualBox 6.1.28+ on macOS and Linux
refuses host-only ranges outside `192.168.56.0/21` unless you say otherwise. The
`/etc/vbox` directory usually does not exist yet.

```bash
sudo mkdir -p /etc/vbox
echo '* 192.168.0.0/16' | sudo tee /etc/vbox/networks.conf
cat /etc/vbox/networks.conf
```

**Checkpoint:** `* 192.168.0.0/16`

**1c. Create the host-only network and give the host `192.168.83.1`.**

```bash
VBoxManage hostonlyif create
VBoxManage list hostonlyifs | grep -E 'Name|IPAddress'
```

Note the name it printed (almost always `vboxnet0`; use yours below).

```bash
VBoxManage hostonlyif ipconfig vboxnet0 --ip 192.168.83.1 --netmask 255.255.255.0
VBoxManage dhcpserver modify --ifname vboxnet0 --disable || true
ifconfig vboxnet0 | grep inet
```

**Checkpoint:** `inet 192.168.83.1 netmask 0xffffff00`

The DHCP server is turned off on purpose: every address in this project is
static and written into `/etc/hosts`, `proxy_pass` and the firewall rules. A
lease that changed would break all three at once.

> **If it went wrong:** macOS may block the VirtualBox kernel extension. Open
> System Settings → Privacy & Security, click *Allow* next to the Oracle entry,
> reboot, and run 1c again. In the VirtualBox GUI the same thing lives under
> Tools → Network → Host-only Networks.

---

## 2. Create the two VMs

> **Run on:** the host (Mac), VirtualBox GUI + Terminal
> **Prompt must show:** your normal Mac prompt

Create each VM with: **Ubuntu Server 24.04 LTS (or 22.04) amd64, no desktop**,
1–2 vCPU, **VM1 1 GB RAM**, **VM2 2 GB RAM**, 10–15 GB disk.

During the Ubuntu installer:

- choose the **minimal** install;
- **tick "Install OpenSSH server"** — without it you cannot SSH in later;
- create the same admin user on both VMs (this runbook calls it `lab`);
- skip the snap suggestions.

Set both adapters for each VM (names must match exactly):

```bash
VBoxManage modifyvm "bscs25083-web" --nic1 nat --nic2 hostonly --host-only-adapter2 vboxnet0
VBoxManage modifyvm "bscs25083-api" --nic1 nat --nic2 hostonly --host-only-adapter2 vboxnet0
VBoxManage showvminfo "bscs25083-web" | grep -E '^NIC [12]:'
VBoxManage showvminfo "bscs25083-api" | grep -E '^NIC [12]:'
```

**Checkpoint:** for each VM, `NIC 1` says `Attachment: NAT` and `NIC 2` says
`Attachment: Host-only Interface 'vboxnet0'`.

> Adapter 1 **must** be NAT and Adapter 2 **must** be host-only, in that order —
> the netplan file assumes the first interface is the NAT one. Never use an
> *Internal Network* for the lab adapter: the host could then not reach the VMs,
> and the host is the client in every test.

---

## 3. Hostname on each VM

> **Run on:** VM1 console, then repeat on VM2
> **Prompt must show:** `lab@ubuntu` before, `lab@bscs25083-web` after

On **VM1**:

```bash
sudo hostnamectl set-hostname bscs25083-web
sudo sed -i 's/^127\.0\.1\.1.*/127.0.1.1\tbscs25083-web/' /etc/hosts
exec bash
hostname
```

**Checkpoint:** the prompt now reads `lab@bscs25083-web:~$` and `hostname`
prints `bscs25083-web`.

On **VM2**, identically with `bscs25083-api`:

```bash
sudo hostnamectl set-hostname bscs25083-api
sudo sed -i 's/^127\.0\.1\.1.*/127.0.1.1\tbscs25083-api/' /etc/hosts
exec bash
hostname
```

**Checkpoint:** prompt reads `lab@bscs25083-api:~$`.

The `127.0.1.1` line is edited too so `sudo` stops warning "unable to resolve
host". This is also the line that makes `gethostbyname(gethostname())` return
`127.0.1.1` on Ubuntu — the trap Appendix B.6 warns about, and the reason the
API reads its lab IP from `HOST_IP` instead.

---

## 4. Static IP with netplan

> **Run on:** VM1 console (**the console, not SSH** — you are changing the
> network under your own feet)
> **Prompt must show:** `lab@bscs25083-web`

**4a. Find the interface names.**

```bash
ip -br link
```

**Checkpoint:** three lines — `lo`, then the NAT adapter (usually `enp0s3`),
then the host-only adapter (usually `enp0s8`). **Write down the MAC address of
the second one**; the Part 2.1 addressing table in the report asks for it.

**4b. Install the configuration.** The file is `deploy/netplan/50-lab.yaml` in
this repository; it is thoroughly commented, so read it once. If you have not
cloned the repository on this VM yet, type the file out by hand — it is nine
lines of actual configuration.

```bash
sudo mv /etc/netplan/50-cloud-init.yaml /root/50-cloud-init.yaml.bak 2>/dev/null || \
sudo mv /etc/netplan/00-installer-config.yaml /root/00-installer-config.yaml.bak 2>/dev/null || true
sudoedit /etc/netplan/50-lab.yaml
```

Paste this, changing `enp0s3`/`enp0s8` if yours differ:

```yaml
network:
  version: 2
  ethernets:
    enp0s3:
      dhcp4: true
    enp0s8:
      dhcp4: false
      dhcp6: false
      addresses:
        - 192.168.83.10/24
```

> **VM2 uses `192.168.83.20/24`.** That single line is the only difference.
> There is deliberately **no gateway** on the host-only adapter — the `/24`
> address alone creates the on-link route for `192.168.83.0/24`, and the default
> route comes from the NAT adapter's DHCP lease.

**4c. Apply it.**

```bash
sudo chmod 600 /etc/netplan/50-lab.yaml
sudo netplan try          # press ENTER within 120 s to keep it
```

`netplan try` rolls the change back by itself if you lose your connection, which
is why it is the right command here and `netplan apply` is not.

**4d. Checkpoint.**

```bash
ip -br addr
ip route
```

**Expected on VM1:**

```
lo               UNKNOWN        127.0.0.1/8 ::1/128
enp0s3           UP             10.0.2.15/24 ...
enp0s8           UP             192.168.83.10/24 ...

default via 10.0.2.2 dev enp0s3 proto dhcp ...
10.0.2.0/24 dev enp0s3 proto kernel scope link src 10.0.2.15
192.168.83.0/24 dev enp0s8 proto kernel scope link src 192.168.83.10
```

The two things that must be true: `192.168.83.10/24` is on `enp0s8`, and there
is **exactly one** `default via` line, pointing at the NAT adapter. Two default
routes means a gateway crept into the lab adapter — remove it.

**4e. Stop cloud-init undoing this at the next boot.**

```bash
echo 'network: {config: disabled}' | sudo tee /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg
sudo reboot
```

After the reboot, log back in and run `ip -br addr` again.

**Checkpoint:** `192.168.83.10/24` is still there. (This is the single most
common way a working lab breaks overnight.)

**Now repeat all of step 4 on VM2 with `192.168.83.20/24`.**

---

## 5. Prove the network works

> **Run on:** host, then VM1, then VM2
> **Prompt must show:** the relevant machine's name in each block

**5a. From the host:**

```bash
ping -c 3 192.168.83.10
ping -c 3 192.168.83.20
```

**5b. From VM1** (prompt `lab@bscs25083-web`):

```bash
ping -c 3 192.168.83.20
ping -c 3 192.168.83.1
ip neigh
```

**5c. From VM2** (prompt `lab@bscs25083-api`):

```bash
ping -c 3 192.168.83.10
ping -c 3 192.168.83.1
ip neigh
```

**Checkpoint:** `0% packet loss` in all six directions, and `ip neigh` now lists
the other machines with a MAC address and state `REACHABLE` or `STALE`.

Ping **before** reading `ip neigh` — the ARP cache is empty until something has
actually been sent, and an empty `ip neigh` is not evidence of anything.

**5d. SSH in from the host**, and work over SSH from here on (it is much easier
to copy and paste, and screenshots are cleaner):

```bash
ssh lab@192.168.83.10     # VM1
ssh lab@192.168.83.20     # VM2
```

**Checkpoint:** the prompt reads `lab@bscs25083-web` / `lab@bscs25083-api`.

---

## 6. Get the code onto both VMs

> **Run on:** VM1 and VM2
> **Prompt must show:** `lab@bscs25083-web` / `lab@bscs25083-api`

```bash
sudo apt-get update
sudo apt-get install -y git
git clone https://github.com/ahmarhammad31/CN-project01-secure-fullstack-83-97.git ~/lab
cd ~/lab && ls
```

**Checkpoint:** `backend  deploy  docker  docs  frontend  nginx  ufw  README.md`

Everything below assumes you are in `~/lab`. The repository contains **no
secrets** — every real value is generated on the VM itself, in step 7.

---

## 7. VM2 — database, then API

> **Run on:** VM2
> **Prompt must show:** `lab@bscs25083-api`

**7a. PostgreSQL** (installs it, binds it to `127.0.0.1`, creates the `lab_app`
role and the `donorlab` database, loads the schema, and checks the socket):

```bash
cd ~/lab
sudo ./deploy/scripts/setup-db-vm2.sh
```

**Checkpoint:** the script ends with

```
OK. PostgreSQL 16.x is listening on 127.0.0.1:5432 only.
```

and the `ss -tulnp` block above it shows `127.0.0.1:5432` — **not** `0.0.0.0:5432`
and not `*:5432`. The script exits non-zero if that is not true, so a silent pass
is not possible.

This is also where the machine's secrets are created, once, in
`/etc/lab-api/env` (mode `0600`, root-owned). They are generated with
`openssl rand` and never printed. Do not copy that file anywhere.

> **If it went wrong:** `sudo journalctl -u postgresql -n 30 --no-pager`, and
> check `sudo grep -E '^\s*host' /etc/postgresql/*/main/pg_hba.conf` shows
> exactly one line.

**7b. The API service:**

```bash
sudo ./deploy/scripts/setup-api-vm2.sh
```

This installs Node 22, copies `backend/` to `/opt/lab-api`, runs
`npm ci --omit=dev`, installs `lab-api.service` and starts it. It reuses the
`DB_PASSWORD` that step 7a already put in `/etc/lab-api/env`, so the two always
agree.

**Checkpoint:** the script prints

```
Active: active (running)
...
{"success":true,"data":{"status":"ok","hostname":"bscs25083-api","ip":"192.168.83.20","database":true}}
...
OK. lab-api is running on 192.168.83.20:8000 as the labapi user.
```

Three things to verify by eye: `active (running)`, `"hostname":"bscs25083-api"`,
and **`"database":true`**. A `false` there means the API is fine but PostgreSQL
is not reachable.

Also confirm the bind address in the `ss` block:

```bash
sudo ss -tulnp | grep 8000
```

**Expected:** `tcp LISTEN 0 511 192.168.83.20:8000 0.0.0.0:* users:(("node",...))`

It must say `192.168.83.20:8000`, **not** `0.0.0.0:8000` and not `127.0.0.1:8000`.
Binding to the one lab address means the API socket does not even exist on the
NAT adapter — the first of the two layers protecting it, the firewall being the
second.

**7c. Create the admin account** (the password is typed at a hidden prompt and
is never stored in a file or in your shell history):

```bash
sudo ./deploy/scripts/setup-api-vm2.sh --seed-admin
```

**Checkpoint:** `[seed] admin created: admin@lab.local (id 1, role admin)`

Pick something you will remember: 8–72 characters, at least one letter and one
digit. Re-running this resets the password rather than creating a second admin.

**7d. Confirm it survives a reboot** — the PDF asks for a service that starts on
boot:

```bash
sudo systemctl is-enabled lab-api
sudo reboot
# ... wait, ssh back in ...
curl -s http://192.168.83.20:8000/api/v1/health
```

**Checkpoint:** `enabled`, and after the reboot the health JSON comes back with
`"database":true` without you starting anything.

---

## 8. VM1 — certificate, Nginx, frontend

> **Run on:** VM1
> **Prompt must show:** `lab@bscs25083-web`

**8a. Name resolution for the backend** (PDF Part 2.2). Nginx must proxy to the
**name** `api.lab.local`, not to the IP:

```bash
echo "192.168.83.20 api.lab.local" | sudo tee -a /etc/hosts
getent hosts api.lab.local
```

**Checkpoint:** `192.168.83.20    api.lab.local`

`getent` goes through the same NSS path a program does, so it proves the lookup
works rather than just that the line is in the file. `/etc/hosts` wins over DNS
because `/etc/nsswitch.conf` lists `files` before `dns`.

**8b. Install Nginx and generate the certificate:**

```bash
sudo apt-get install -y nginx
cd ~/lab
sudo ./deploy/scripts/gen-cert.sh bscs25083-web 192.168.83.10 /etc/ssl/lab
```

**Checkpoint:**

```
subject=CN=bscs25083-web
issuer=CN=bscs25083-web
notBefore=... notAfter=... (one year later)
X509v3 Subject Alternative Name:
    DNS:bscs25083-web, IP Address:192.168.83.10
```

Both SAN entries must be there: the DNS name for
`curl --cacert web.crt https://bscs25083-web/...`, and the IP for
`openssl s_client -connect 192.168.83.10:443`. Subject and issuer are the same
string because the certificate signs itself — that is what "self-signed" means
and why a browser warns about it.

> Do not run this twice once the host already trusts the certificate: a second
> run makes a **different** certificate and the copy on the host stops matching.

**8c. The web root, for the frontend build:**

```bash
sudo mkdir -p /var/www/app
sudo chown "$USER" /var/www/app
ls -ld /var/www/app
```

**Checkpoint:** owned by `lab`, so `scp` in step 8e can write into it without
`sudo`.

**8d. The site configuration:**

```bash
sudo cp ~/lab/nginx/lab /etc/nginx/sites-available/lab
sudo ln -sf /etc/nginx/sites-available/lab /etc/nginx/sites-enabled/lab
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
```

**Checkpoint:**

```
nginx: configuration file /etc/nginx/nginx.conf test is successful
```

Removing the stock `default` site matters: it is also a `default_server` on port
80 and it would answer first, so you would see the Nginx welcome page instead of
the redirect to HTTPS.

```bash
sudo systemctl reload nginx
sudo ss -tulnp | grep -E ':(80|443)'
```

**Checkpoint:** `nginx` is listening on both `0.0.0.0:80` and `0.0.0.0:443`.
Unlike the API, Nginx *should* listen on all interfaces: it is the public face
of the application.

**8e. Build the frontend on the host and copy it over.**

> **Run on:** the host (Mac) — Node 22 is installed there, not on VM1
> **Prompt must show:** your normal Mac prompt

```bash
cd <path-to-repo>/frontend
npm ci
npm run build
ls dist
```

**Checkpoint:** `dist/` contains `index.html` and an `assets/` folder.

```bash
scp -r dist/. lab@192.168.83.10:/var/www/app/
ssh lab@192.168.83.10 'ls -l /var/www/app'
```

**Checkpoint:** `index.html` and `assets/` are now on VM1.

The build is static files only — no secrets, no cryptography. It calls the API
with relative `/api/v1/...` URLs, so the same build works unchanged on VM1 and
in the Docker deployment.

> Re-deploying later? `rsync -av --delete dist/ lab@192.168.83.10:/var/www/app/`
> also removes last build's stale hashed asset files.

**8f. End-to-end check, still from the host:**

```bash
curl -k https://192.168.83.10/api/v1/health
curl -ks -o /dev/null -w '%{http_code}\n' http://192.168.83.10/
```

**Checkpoint:**

```
{"success":true,"data":{"status":"ok","hostname":"bscs25083-api","ip":"192.168.83.20","database":true}}
301
```

Read that first line carefully: you asked **VM1** and `bscs25083-api` answered.
That one field proves the whole chain — TLS terminated on VM1, proxied over the
lab network to VM2 by name, served by the API, which reached PostgreSQL on its
own loopback. The `301` is port 80 redirecting to HTTPS.

**8g. Trust the certificate on the host**, so you can drop `-k` (PDF Part 3):

> **Run on:** the host (Mac)

```bash
scp lab@192.168.83.10:/etc/ssl/lab/web.crt ~/web.crt
echo "192.168.83.10 bscs25083-web" | sudo tee -a /etc/hosts
curl --cacert ~/web.crt https://bscs25083-web/api/v1/health
```

**Checkpoint:** the health JSON, with **no** certificate warning and no `-k`.

Copy the **certificate only**. The private key `/etc/ssl/lab/web.key` never
leaves VM1 — it is mode `600` for exactly that reason.

**8h. Open the app in a browser** at `https://bscs25083-web/` and log in with the
admin account from step 7c. Accept the self-signed warning once.

**Checkpoint:** you can log in, add a donor record, and see it in the table.

---

## 9. Firewalls — last

> **Run on:** VM2 first, then VM1
> **Prompt must show:** `lab@bscs25083-api`, then `lab@bscs25083-web`

Do **not** do this before step 8 passes. Everything up to here must already work.

**9a. Record the "before" scan** for the Part 4 table, from the host:

```bash
nmap -Pn -p 22,80,443,8000,3306,5432 192.168.83.10
nmap -Pn -p 22,80,443,8000,3306,5432 192.168.83.20
```

Save this output — you cannot take it again afterwards. Expect `open` for 22/80/443
on VM1 and 22/8000 on VM2, and `closed` for everything else. **`closed`, not
`filtered`**: with no firewall the packet reaches the machine and the kernel
replies "nothing is listening here". After UFW the same ports read `filtered`,
because the packet is dropped before any socket sees it. Explaining that
difference is a marked question.

**9b. VM2:**

```bash
cd ~/lab
sudo ./ufw/vm2-api.sh
```

**Checkpoint:**

```
To                         Action      From
--                         ------      ----
22/tcp                     ALLOW IN    192.168.83.1
8000/tcp                   ALLOW IN    192.168.83.10
...
OK: port 8000 is restricted to 192.168.83.10 and there is no rule for 5432.
```

Default policy must read `deny (incoming), allow (outgoing)`. There must be **no
line mentioning 5432 at all** — the database is already on loopback only, so the
default-deny policy covers it and an explicit rule would just be noise.

> The script refuses to run if your SSH session comes from an address it is not
> about to allow, so it cannot lock you out by surprise. If it stops you, read
> the message: it tells you the exact command to use instead.

**9c. VM1:**

```bash
cd ~/lab
sudo ./ufw/vm1-web.sh
```

**Checkpoint:**

```
22/tcp                     ALLOW IN    192.168.83.1
443/tcp                    ALLOW IN    Anywhere
80/tcp                     ALLOW IN    Anywhere
```

**9d. Prove nothing broke, and that the rules bite** — from the host:

```bash
curl -k https://192.168.83.10/api/v1/health      # still works
nc -vz 192.168.83.20 8000                        # must now FAIL / time out
nc -vz 192.168.83.20 5432                        # must FAIL
nmap -Pn -p 22,80,443,8000,3306,5432 192.168.83.20
```

**Checkpoint:** the app still works through VM1, but the host can no longer
reach the API directly, and `nmap` now reports `filtered` where it said `closed`.
That gap — VM1 may talk to `192.168.83.20:8000`, the host may not, even though
both are on the same subnet — is the whole point of Part 4.

Now capture the submission evidence from **both** VMs:

```bash
sudo ufw status verbose
sudo ufw status numbered
```

---

## 10. You are done — what to do next

- Work through `docs/TESTING.md` and collect every piece of evidence for Parts 2
  to 6. It is ordered by part and marks which machine each command runs on.
- Part 5 (Docker, VM3) is separate: build `bscs25083-docker` the same way through
  step 5, then follow `docker/README.md`. **Do not enable UFW on VM3** — Docker
  publishes ports with its own iptables rules that bypass UFW, which is itself
  one of the comparisons the report asks for.
- Part 6 (break and fix) needs two people and a working lab. Inject faults from
  the **VM console**, never over SSH — several of them cut the SSH session.

---

## Quick reference

**Where does each thing live?**

| Thing | Path | Machine |
|---|---|---|
| Nginx site | `/etc/nginx/sites-available/lab` | VM1 |
| TLS certificate + key | `/etc/ssl/lab/web.crt`, `web.key` (mode 600) | VM1 |
| Built frontend | `/var/www/app` | VM1 |
| `api.lab.local` mapping | `/etc/hosts` | VM1 |
| API code | `/opt/lab-api` (root-owned, service cannot write it) | VM2 |
| API secrets | `/etc/lab-api/env` (mode 600) | VM2 |
| systemd unit | `/etc/systemd/system/lab-api.service` | VM2 |
| PostgreSQL config | `/etc/postgresql/<version>/main/` | VM2 |
| netplan | `/etc/netplan/50-lab.yaml` (mode 600) | VM1, VM2 |

**Commands you will want again**

```bash
sudo journalctl -u lab-api -f          # VM2: one line per request
sudo systemctl restart lab-api         # VM2
sudo nginx -t && sudo systemctl reload nginx    # VM1
sudo tail -f /var/log/nginx/access.log          # VM1
sudo ufw status numbered               # either VM
```

**Redeploying after a code change**

```bash
cd ~/lab && git pull                   # on the VM
sudo ./deploy/scripts/setup-api-vm2.sh # VM2: re-copies, re-installs, restarts
# VM1: rebuild on the host, then rsync dist/ to /var/www/app again
```

Both setup scripts are safe to re-run. Neither ever rewrites `/etc/lab-api/env`
once it exists, so your database password and admin account survive.
