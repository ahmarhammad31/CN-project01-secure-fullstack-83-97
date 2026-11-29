# backend — Blood Donor Registry API

Express 5 + PostgreSQL REST API, served at `/api/v1`. Runs on VM2
(`192.168.83.20:8000`) behind the Nginx reverse proxy on VM1; PostgreSQL sits
on the same machine, bound to `127.0.0.1:5432`.

No secret is stored in this folder. Real values live only in `.env`, which is
git-ignored, and in `/etc/lab-api/env` (mode 600) on VM2.

## 1. Install

```sh
cd backend
npm ci            # or `npm install` the first time, to create package-lock.json
```

Node 20 or newer.

## 2. Create the database

PostgreSQL must already be installed and running. As a superuser:

```sh
psql -v ON_ERROR_STOP=1 -c "CREATE ROLE lab_app LOGIN PASSWORD '<DB_PASSWORD>';"
psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE donorlab OWNER lab_app;"
psql -v ON_ERROR_STOP=1 -d donorlab -f sql/schema.sql
```

`sql/schema.sql` is idempotent, so it is safe to re-run after any change.

On VM2 also set `listen_addresses = '127.0.0.1'` in `postgresql.conf` and add
exactly one line to `pg_hba.conf`:

```
host    donorlab    lab_app    127.0.0.1/32    scram-sha-256
```

so the database is reachable by the backend on this machine and by nothing
else on the network.

## 3. Configure

```sh
cp .env.example .env
```

Fill in every `<...>` placeholder. Generate the secrets, do not invent them:

```sh
openssl rand -base64 48   # JWT_SECRET      (at least 32 characters)
openssl rand -base64 32   # ENCRYPTION_KEY  (must decode to exactly 32 bytes)
openssl rand -base64 24   # DB_PASSWORD
```

For local development over plain http, set `COOKIE_SECURE=false` and
`BIND_HOST=127.0.0.1`. Everywhere else leave `COOKIE_SECURE=true`.

The API refuses to start if a variable is missing or malformed, and names the
variable in the error without ever printing its value.

## 4. Seed the admin

```sh
npm run seed
```

Uses `ADMIN_EMAIL` and `ADMIN_PASSWORD` from the environment. It is the only
way to create an administrator — `POST /auth/register` always creates a plain
`user`. Re-running it resets that account's password. It prints the email
address only.

## 5. Run

```sh
npm start     # node src/server.js
npm run dev   # same, with --watch for development
```

With the frontend's Vite dev server running (`cd ../frontend && npm run dev`),
the app is on <http://localhost:5173> and Vite proxies `/api` to port 8000, so
the browser sees one origin exactly as it will on VM1.

## 6. Quick test

```sh
curl -s http://127.0.0.1:8000/api/v1/health | jq
# {"success":true,"data":{"status":"ok","hostname":"...","ip":"...","database":true}}

curl -s -i -c /tmp/jar -X POST http://127.0.0.1:8000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@lab.local","password":"<ADMIN_PASSWORD>"}'
# look for: Set-Cookie: token=...; Max-Age=900; Path=/; HttpOnly; SameSite=Strict

curl -s -b /tmp/jar http://127.0.0.1:8000/api/v1/auth/me | jq
```

## 7. What is in here

| Path | What it does |
|---|---|
| `src/config.js` | reads and validates the environment once; exits with a named error if anything is wrong |
| `src/db.js` | the `pg` pool, the `SELECT 1` health probe, and the error classifier behind 503 vs 500 |
| `src/crypto.js` | AES-256-GCM encrypt/decrypt for the phone number (`v1:iv:tag:ciphertext`) |
| `src/schemas.js` | every zod schema and every validation message |
| `src/app.js` | builds the Express app: helmet, morgan, body limit, routers, 404, error handler |
| `src/server.js` | binds `BIND_HOST:PORT` and shuts down cleanly on SIGTERM |
| `src/middleware/auth.js` | bcrypt helpers, JWT signing, cookie flags, `requireAuth`, `requireAdmin` |
| `src/middleware/validate.js` | runs a schema and turns failures into `400 VALIDATION_ERROR` |
| `src/routes/` | `health`, `auth`, `donors`, `admin` |
| `src/utils/respond.js` | the `{success,data}` / `{success:false,error}` envelope |
| `src/utils/network.js` | picks the lab IP that `/health` reports |
| `sql/schema.sql` | the two tables, idempotent |
| `scripts/seed-admin.js` | creates or resets the admin account |
| `Dockerfile`, `.dockerignore` | the Part 5 image: `node:22-bookworm-slim`, `npm ci --omit=dev`, runs as `node` |
| `deploy/lab-api.service` | the systemd unit for VM2, with install notes |

## 8. API

Every response is `{"success":true,"data":...}` or
`{"success":false,"error":{"code","message","details"?}}`, with
`Cache-Control: no-store`.

| Route | Auth | Success |
|---|---|---|
| `GET /api/v1/health` | none | `{status,hostname,ip,database}` |
| `POST /api/v1/auth/register` | none | 201 `{id,name,email,role}` (always `user`; no cookie) |
| `POST /api/v1/auth/login` | none | 200 `{id,name,email,role}` + the `token` cookie |
| `POST /api/v1/auth/logout` | none | 200 `{loggedOut:true}` |
| `GET /api/v1/auth/me` | cookie | 200 `{id,name,email,role}` |
| `PUT /api/v1/auth/password` | cookie | 200 `{updated:true}` |
| `GET /api/v1/donors` | cookie | 200 array (admins get every record, with `owner_email`) |
| `POST /api/v1/donors` | cookie | 201 the record |
| `GET/PUT/DELETE /api/v1/donors/:id` | cookie | 200; only the owner or an admin |
| `GET /api/v1/admin/users` | admin | 200 `[{id,name,email,role,created_at,donor_count}]` |
| `GET /api/v1/admin/stats` | admin | 200 `{users,donors,available_donors,by_blood_group}` |

Errors: 400 `VALIDATION_ERROR` / `INVALID_JSON`, 401 `UNAUTHENTICATED` (no or
bad token) and 401 `INVALID_CREDENTIALS` (wrong password in the body — these
two are never merged, because only the first ends the session), 403
`FORBIDDEN`, 404 `NOT_FOUND`, 409 `EMAIL_IN_USE`, 413 `PAYLOAD_TOO_LARGE`, 500
`INTERNAL_ERROR`, 503 `DATABASE_UNAVAILABLE`. **429 comes from Nginx, never
from this API.**
