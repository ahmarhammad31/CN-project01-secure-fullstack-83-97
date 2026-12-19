# Part 5: Docker deployment (VM3 `bscs25083-docker`, 192.168.83.30)

Three containers on one user-defined bridge network `lab-net`:

| Service | Image | Reachable from | Published port |
|---|---|---|---|
| `web` (container `lab-web`) | `nginx:stable` + the built frontend | the lab network | **443 only** |
| `api` (container `lab-api`) | built from `../backend/Dockerfile` | other containers (`api:8000`) | none |
| `db` (container `lab-db`) | `postgres:16`, data in the `db-data` volume | other containers (`db:5432`) | none |

Do **not** enable UFW on this VM: ports published by Docker bypass it (PDF Part 5).

## 1. Prerequisites on the VM
Docker Engine (not Docker Desktop) with the Compose plugin, the repo cloned, and internet through the NAT adapter for pulling images. Run everything below from `docker/`.

## 2. Configure and start
```bash
cd docker
cp .env.example .env            # replace every <...> value (commands are in the file); never commit .env
../deploy/scripts/gen-cert.sh bscs25083-docker 192.168.83.30 ./certs
docker compose up -d --build
docker compose ps               # all three should be "healthy" / running
```

Create the admin account once (the password is typed here, not stored in any file):
```bash
docker compose exec -e ADMIN_EMAIL=admin@lab.local -e ADMIN_PASSWORD='<ADMIN_PASSWORD>' api node scripts/seed-admin.js
```

## 3. Check it works
```bash
curl -k https://localhost/api/v1/health            # database must be true
curl -k -I http://localhost                        # nothing listens on 80: connection refused is correct
```
From the Mac (client 192.168.83.1), trust the certificate instead of `-k`:
```bash
scp <user>@192.168.83.30:~/<repo>/docker/certs/web.crt .     # certificate only, never the key
echo "192.168.83.30 bscs25083-docker" | sudo tee -a /etc/hosts
curl --cacert web.crt https://bscs25083-docker/api/v1/health
```
Rate limit and 401/403 (repeat the Part 1 tests): six wrong logins in a row give `401 401 401 401 429 429`.

## 4. Part 5.2 evidence commands
```bash
docker network ls
docker network inspect lab-net                      # subnet, gateway, container IPs
docker exec lab-web getent hosts api                # name resolution by service name
docker exec lab-web getent hosts db
ip addr show                                        # find the Docker bridge (br-xxxx)
sudo iptables -t nat -L -n -v                       # DOCKER chain: DNAT for 443 only
nc -vz 192.168.83.30 8000    # from the Mac: must fail (api not published)
nc -vz 192.168.83.30 5432    # from the Mac: must fail (db not published)
nmap -Pn -p 80,443,8000,5432 192.168.83.30          # only 443 open
```

## 5. Useful
```bash
docker compose logs -f api            # one line per request
docker compose restart web            # after editing nginx.conf
docker compose down                   # stop and remove containers (data volume kept)
docker compose down -v                # ALSO deletes the database volume
```
The schema (`backend/sql/schema.sql`) loads only the first time the database volume is created. After `down -v` it loads again.

## 6. Public AWS server (not part of the lab)
`docker-compose.aws.yml` adds two things on top of `docker-compose.yml`, so the lab VM is unaffected:
- port 80, which only redirects to `https://donor-registry.duckdns.org`;
- a shared demo account, shown on the login page. Its password is public and the API refuses to change it.

```bash
docker compose -f docker-compose.yml -f docker-compose.aws.yml up -d --build --wait
docker exec lab-api node scripts/seed-demo.js      # create or reset the demo account and its made-up donors
```
