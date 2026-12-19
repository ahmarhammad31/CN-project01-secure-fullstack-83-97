# Blood Donor Registry

A secure three-tier web app for registering and managing blood donors, built with React, Express and PostgreSQL behind an Nginx TLS reverse proxy.

**Live app: [donor-registry.duckdns.org](https://donor-registry.duckdns.org)** · [API health check](https://donor-registry.duckdns.org/api/v1/health)

We deployed the same app three ways: across two Ubuntu VMs, with Docker Compose on a third VM, and on AWS EC2. It was built for the Computer Networks lab at ITU Lahore.

> **Try it without registering:** open the live app and click **Log in as demo**. The records are made up and reset every hour. Please don't enter real donor details.

<img width="1303" height="972" alt="Donors page in the demo account" src="https://github.com/user-attachments/assets/6b035c7c-7ffc-4e41-9028-0f5365bd7412" />

## Features

- **Users** register, log in, change their password, and add, edit or delete their own donor records.
- **Admins** see and manage every record, with a dashboard of total users, total and available donors, and a count for each blood group.

## Architecture

```mermaid
flowchart LR
    B[Browser] -->|HTTPS 443| N

    subgraph EC2[AWS EC2: Docker Compose]
        N[web<br/>Nginx + React build] -->|api:8000| A[api<br/>Express 5]
        A -->|db:5432| D[(db<br/>PostgreSQL 16)]
        D --- V[/db-data volume/]
    end
```

Nginx serves the React build and proxies `/api/` to Express. The containers find each other by service name on a private bridge network. The API and database ports are never published.

## Security

| Area | What we did |
|---|---|
| Passwords | Hashed with bcrypt, cost 12 |
| Sessions | 15-minute JWT in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie |
| Phone numbers | Encrypted in the database with AES-256-GCM, using a new IV each time |
| Input | Validated on the server with Zod; unknown fields are dropped, so nobody can register as an admin |
| SQL | Parameterised queries |
| Access control | `401` when not logged in, `403` when the record or page isn't yours; the role is read from the database on each request |
| Login attempts | Limited by Nginx to 5 per minute per IP with a burst of 3, then `429` |
| Login errors | Same message and a password hash check either way, so a response doesn't reveal whether an email exists |
| Containers | The API runs as a non-root user; secrets come from environment variables, not the image |

## Deployments

### AWS EC2 (live)

- Runs Nginx, Express and PostgreSQL with Docker Compose
- TLS certificate from Let's Encrypt, renewed automatically
- Admin access through AWS Systems Manager Session Manager, so there is no open SSH port
- Only ports 80 and 443 are open to the internet, and port 80 redirects to HTTPS

The AWS settings are in `docker/docker-compose.aws.yml`, which adds the HTTPS redirect and the demo account to the lab setup. The Let's Encrypt setup is done on the server and is not included here.

### Ubuntu VMs (lab)

| Host | IP | Role |
|---|---|---|
| Client | `192.168.83.1` | Admin and testing |
| `bscs25083-web` | `192.168.83.10` | Nginx and the React build |
| `bscs25083-api` | `192.168.83.20` | Express API, with PostgreSQL on `127.0.0.1` only |
| `bscs25083-docker` | `192.168.83.30` | Docker Compose version |

On the web and API VMs, UFW blocks incoming traffic by default. SSH is allowed only from the client, and port 8000 only from the web VM.

Build steps are in the [VM runbook](docs/VM-RUNBOOK.md), and the network, TLS and firewall tests are in [TESTING.md](docs/TESTING.md).

## Run it locally with Docker

You need Docker with the Compose plugin, plus Bash and OpenSSL (on Windows, use WSL).

```bash
git clone https://github.com/ahmarhammad31/CN-project01-secure-fullstack-83-97.git
cd CN-project01-secure-fullstack-83-97/docker
cp .env.example .env
```

Replace every `<...>` value in `.env`. The file lists the command that generates each one. Then create a certificate and start the app:

```bash
bash ../deploy/scripts/gen-cert.sh localhost 127.0.0.1 ./certs
docker compose up -d --build
```

Open <https://localhost>. Your browser will warn you about the self-signed certificate, which is expected.

To create an admin account, choose your own password:

```bash
docker compose exec -e ADMIN_EMAIL=admin@lab.local -e ADMIN_PASSWORD='<ADMIN_PASSWORD>' api node scripts/seed-admin.js
```

To work on the code without Docker, see the [backend](backend/README.md) and [frontend](frontend/README.md) guides.

## API

All routes start with `/api/v1`.

| Method | Route | Access |
|---|---|---|
| `GET` | `/health` | Public |
| `POST` | `/auth/register`, `/auth/login`, `/auth/logout` | Public |
| `GET` | `/auth/me` | Logged in |
| `PUT` | `/auth/password` | Logged in |
| `GET`, `POST` | `/donors` | Logged in (users list their own records, admins list all) |
| `GET`, `PUT`, `DELETE` | `/donors/:id` | Owner or admin |
| `GET` | `/admin/users`, `/admin/stats` | Admin |

## Project structure

```
frontend/   React 19 + Vite app
backend/    Express 5 API, database schema, and admin and demo seed scripts
docker/     Docker Compose file, web image and Nginx config
nginx/      Nginx config for the web VM
ufw/        Firewall scripts for both VMs
deploy/     Netplan config, certificate and setup scripts
docs/       VM runbook and testing guide
```

## Team

- **Ahmar Hammad** (BSCS25097): Express API, PostgreSQL schema, authentication, encryption and validation. [GitHub](https://github.com/ahmarhammad31) · [Portfolio](https://ahmarhammad31.github.io)
- **Aaiz Ahmad** (BSCS25083): React frontend, Nginx and Docker configuration, firewall and deployment scripts

We set up and tested the VMs, TLS, firewall and Docker deployment together.

Instructor: Mr. Zeeshan Ali, Information Technology University (ITU), Lahore
