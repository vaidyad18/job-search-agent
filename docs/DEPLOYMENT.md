# Deploying: AWS EC2 + Vercel (one environment)

The app has **one** deployment, which is also its long-term home. There is no separate staging environment: you check
the new deployment with a few synthetic records, remove them, then import your real data into the same place (sections
12 to 14).

Status: **prepared in the repository (R1.4), not created yet.** Every AWS and Vercel step below is manual, and you do it
yourself. Local development is unchanged ([SETUP.md](SETUP.md)).

```
Browser ──► https://<project>.vercel.app                      Vercel Hobby: the static app
              └─ /api/*  → Vercel Function api/proxy.js       same-origin proxy (session cookie only, Origin check,
                   │                                            4.5 MB cap, adds X-Proxy-Auth server-side)
                   └──HTTPS──► https://<elastic-ip>:443       AWS EC2, Ubuntu LTS, Docker Engine
                                 caddy  (container)            Let's Encrypt IP certificate, /api/* only, 5 MB cap,
                                   │                           any other path or Host → 404
                                   └──► app:8080 (container)   never published on the host
                                          host check → X-Proxy-Auth → CSRF → session (password sign-in)
                                          └──► /data          EBS volume: app.db (+ WAL), uploads/resumes,
                                                               sessions.json, backups/
```

| Setting | Value at launch |
| --- | --- |
| AI | **Off** (`AI_PROVIDER=none`, `AI_FALLBACK=none`). Ollama runs only on your own computer. |
| Gmail | **Not connected.** No Google credentials on the server. |
| Email sending | **Off** (`EMAIL_SENDING=disabled`). |
| Backend instances / SQLite writers | **One.** Never run a second copy against the same volume. |

Placeholders used below: `<elastic-ip>` (the instance's Elastic IP), `<project>` (the Vercel project name),
`<your-ip>` (your own public IP), `<vol-id>` (the EBS volume ID). Never commit or paste real secrets anywhere.

## 1. What is in the repository

| File | Purpose |
| --- | --- |
| `Dockerfile`, `.dockerignore`, `deploy/docker-entrypoint.sh` | The API image: Node 22, no compiler, no `.env`, no data. Starts as root only to take ownership of `/data` and make it owner-only (700/600), then runs as `node` (uid 1000) with no way to regain privileges. |
| `deploy/aws/compose.yaml` | The two containers. Both restart after a crash, a Docker restart or a reboot. App: no published port, read-only root filesystem, minimal capabilities, refuses to start if `/data` is missing. Caddy: publishes only 443. |
| `deploy/aws/Caddyfile` | HTTPS with a short-lived Let's Encrypt certificate for the Elastic IP; `/api/*` only; 5 MB body cap; no admin endpoint; logs without request headers or URIs. |
| `deploy/aws/backend.env.example`, `caddy.env.example` | Templates for the two root-only files in `/etc/job-agent/`. Placeholders only. |
| `deploy/aws/docker-requires-data.conf` | systemd drop-in: Docker starts only after the EBS volume is mounted. |
| `api/proxy.js`, `vercel.json` | The Vercel Function and build settings (R1.3). |
| `npm run db:backup`, `db:check`, `migrate:*` | Online backup (SQLite backup API), integrity/count/resume check, and migration status and rollback (R1.1). |

## 2. Costs and AWS safeguards (read before creating anything)

Nothing here is free by default. Check your own account first: **Billing and Cost Management → Free Tier** shows which
offer applies and how much credit remains. Prices below are AWS's published on-demand rates for us-east-1 and vary by
region (Mumbai is slightly higher). Confirm them on the EC2, EBS and VPC pricing pages for your region.

| Resource | Approximate cost | Notes |
| --- | --- | --- |
| EC2 `t3.micro` (2 vCPU burst, 1 GiB) | ~$7.6/month | Free Tier eligible. `t3.small` (2 GiB) ~2× if the micro proves tight. |
| Public IPv4 (the Elastic IP) | $0.005/hour ≈ $3.65/month | Charged for every public IPv4, in use or idle. The legacy Free Tier included 750 hours a month on EC2. **An Elastic IP kept while the instance is stopped is still charged.** |
| EBS gp3: 8 GiB root + 4 GiB data | ~$0.08/GiB-month ≈ $1/month | Charged while the volume exists, even with the instance stopped. |
| EBS snapshots (manual, section 15) | ~$0.05/GiB-month of changed data | Only if you take them; delete old ones. |
| Data transfer out | first 100 GB/month free across AWS | This app uses very little. |
| **Total** | **≈ $12–13/month** without Free Tier | |

- **Free Tier, accounts opened from 15 July 2025:** $100 credit at sign-up, plus up to $100 more for completing
  activities. On the *free plan*, nothing is billed, but the plan ends after 6 months or when the credits run out. To
  keep the instance after that you must upgrade to a paid plan. That is a billing decision for you; nothing here does it.
- **Accounts opened before 15 July 2025 (legacy Free Tier):** 750 hours a month of `t2.micro`/`t3.micro` and 30 GB of
  EBS for 12 months from sign-up, plus 750 hours a month of public IPv4. After that, normal rates apply.
- **Don't create:** NAT Gateway, load balancers, Route 53 hosted zones, AWS Backup plans, CloudWatch detailed
  monitoring, extra Elastic IPs or extra volumes. None of them is needed.
- **AWS Budgets:** create a monthly cost budget (for example $5) with email alerts at 50%, 80% and 100% of actual and
  forecasted cost. **Alerts only notify you; they never stop spending.** To stop costs you must stop or terminate
  resources yourself. Stopping the instance still leaves EBS and the Elastic IP charges.

## 3. Networking and security design

The Vercel Function must reach the backend over the internet. Vercel Hobby has **no fixed outbound IP addresses**
(Static IPs are a Pro/Enterprise feature), so port 443 can't be limited to Vercel's addresses. Security therefore
comes from four layers:

1. **AWS security group (the firewall):**

   | Inbound | Port | Source | Why |
   | --- | --- | --- | --- |
   | HTTPS | 443/tcp | 0.0.0.0/0 | Vercel's functions (dynamic IPs). Caddy only. |
   | SSH | 22/tcp | `<your-ip>/32` | Administration, your IP only. Update the rule when your IP changes, or remove it and use AWS Systems Manager Session Manager (no inbound port). |

   Nothing else: not 80, 8080, 2375/2376 (Docker), 2019 (Caddy admin) or 11434 (Ollama). Outbound stays at the default
   "all", which the app needs for job boards and later Gmail, and the instance needs for updates and certificate
   renewal.
2. **The host:**
   - only Caddy's 443 is published;
   - the API container has no port on the host, and the Docker daemon listens only on its local socket (the default);
   - no Ollama, no database server: SQLite is a file on `/data`, never served;
   - require IMDSv2 with hop limit 1, so containers can't read instance metadata;
   - no IAM role is attached;
   - Ubuntu's unattended security upgrades stay on.
3. **Caddy:**
   - TLS 1.2+ with a publicly trusted certificate for the Elastic IP;
   - only `/api/*` is forwarded; every other path, and any other Host, gets 404;
   - bodies over 5 MB are refused;
   - no admin API; no access log, and error logs drop request headers and URIs, so the proxy secret, CSRF tokens,
     cookies and OAuth codes never reach a log.
4. **The app (unchanged):**
   - Host must equal `ALLOWED_HOSTS` (the Elastic IP);
   - every request needs `X-Proxy-Auth` (a constant-time compare);
   - writes need `X-Requested-With`, `Origin = CLIENT_ORIGIN` and the session's CSRF token;
   - a password session with a `__Host-` cookie (Secure, HttpOnly, SameSite=Lax);
   - per-visitor sign-in rate limits (Vercel's `x-real-ip`) plus general and AI rate limits;
   - resumes need a session.

**Alternatives considered:**
- **Cloudflare Quick Tunnel:** no inbound port, but its hostname changes on every restart (Vercel would need
  reconfiguring after every reboot), and Cloudflare offers it for testing only.
- **Cloudflare named tunnel:** needs a domain on Cloudflare, so a paid domain and DNS changes.
- **Tailscale Funnel:** free, outbound-only, with a stable hostname. But it puts a third party in the request path, and
  Tailscale itself advises against using Funnel for services holding sensitive data, which this app does (resumes,
  Gmail tokens).

Direct HTTPS with these four layers is the simplest secure option that needs no extra account or payment.

**Certificate without a domain:** Let's Encrypt issues certificates for IP addresses (generally available since January
2026). They are short-lived (about 6 days) and Caddy renews them automatically. Caddy answers the challenge on port 443
(TLS-ALPN). *This has not been tested against the real Let's Encrypt service yet; it's the first thing to confirm when
the instance exists (section 11).* If issuance fails:
1. Temporarily allow port 80 in the security group and add `- "80:80"` to Caddy's `ports`, which allows the HTTP
   challenge.
2. If that doesn't help either, report it. A free DNS-name service or a domain would be a separate decision.

## 4. AWS resources (all manual; nothing created yet)

| # | Resource | Setting |
| --- | --- | --- |
| 1 | Region | One region near you (e.g. ap-south-1, Mumbai). Everything below in the **same Availability Zone**. |
| 2 | Key pair | ED25519, private key kept only on your computer. |
| 3 | Security group `job-agent` | Section 3 rules. |
| 4 | EC2 instance | Ubuntu Server 24.04 LTS (64-bit x86), `t3.micro`, 8 GiB gp3 root (encrypted), IMDSv2 required, hop limit 1, no IAM role, termination protection on. |
| 5 | EBS volume | gp3, 4 GiB, **encrypted**, same AZ as the instance, name `job-agent-data`. Attached as a second volume; *not* deleted on instance termination. |
| 6 | Elastic IP | One, associated with the instance. It stays the same across stop/start and reboots, so Vercel's `API_ORIGIN` never changes. |
| 7 | AWS Budget | Section 2. |

## 5. Prepare the instance

On the instance (`ssh -i <key> ubuntu@<elastic-ip>`):

```bash
sudo apt-get update && sudo apt-get -y upgrade
# 1 GiB swap: protects the small instance during image builds.
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Install Docker Engine and the Compose plugin from Docker's official apt repository (docs.docker.com → Install Docker
Engine on Ubuntu). Don't add your user to the `docker` group (that is root-equivalent); use `sudo docker`. Then:

```bash
sudo systemctl enable docker containerd
sudo ss -ltnp   # only sshd (22) should be listening on a public address
```

## 6. The EBS data volume at `/data`

**Never format a volume that might hold data.** These steps format only after checking that the volume is empty.

1. Find the volume. On this instance type it appears as an NVMe device, not under the name shown in the console. Match
   it by serial (the volume ID without its dash):
   ```bash
   lsblk -o NAME,SIZE,SERIAL,FSTYPE,MOUNTPOINT
   ```
   The data volume is the 4G device whose SERIAL is `vol<vol-id digits>`, e.g. `/dev/nvme1n1`.
2. Check that it is empty:
   ```bash
   sudo file -s /dev/nvme1n1
   sudo blkid /dev/nvme1n1
   ```
   `data` and no blkid output mean empty. **If it shows a filesystem, stop: it holds data. Don't format it.**
3. Format, only a new, empty volume:
   ```bash
   sudo mkfs.ext4 -L jsa-data /dev/nvme1n1
   ```
4. Make the empty mount point immutable, so nothing can be written to the root disk if the volume is ever missing,
   then mount it by UUID:
   ```bash
   sudo mkdir -p /data && sudo chattr +i /data
   sudo blkid -s UUID -o value /dev/nvme1n1
   ```
   Add one line to `/etc/fstab`:
   ```
   UUID=<uuid> /data ext4 defaults,nofail,noatime 0 2
   ```
   Then mount and check:
   ```bash
   sudo mount -a && findmnt /data
   ```
   `nofail` lets the instance boot even if the volume is missing, so you can still SSH in.
5. Permissions:
   ```bash
   sudo chown root:root /data && sudo chmod 700 /data
   ```
   On every start, the container makes the contents owned by the app user (uid 1000) and owner-only.
6. Make Docker wait for the volume:
   ```bash
   sudo mkdir -p /etc/systemd/system/docker.service.d
   sudo cp deploy/aws/docker-requires-data.conf /etc/systemd/system/docker.service.d/10-requires-data.conf
   sudo systemctl daemon-reload
   ```
   If `/data` isn't mounted, Docker doesn't start, so neither does the app. Compose also refuses a missing `/data`
   (`create_host_path: false`).

## 7. Get the code onto the instance

The repository is private. Either clone it with a **read-only deploy key** (GitHub → repository → Settings → Deploy
keys), or copy a reviewed snapshot from your computer:

```bash
git archive --format=tar <commit> | ssh ubuntu@<elastic-ip> 'sudo mkdir -p /opt/job-agent && sudo tar -xf - -C /opt/job-agent'
```

Deploy a reviewed commit, not an unreviewed branch tip.

## 8. Configuration and secrets

Generate the secrets **on your own computer**:
- `npm run auth:hash-password -w server` gives `APP_PASSWORD_HASH`;
- `npm run auth:secret -w server`, run twice, gives `SESSION_SECRET` and `PROXY_SHARED_SECRET`;
- a new `TOKEN_ENCRYPTION_KEY`. Reuse your local one only when you import your data (section 14).

On the instance:

```bash
sudo install -d -m 700 /etc/job-agent
sudo install -m 600 /opt/job-agent/deploy/aws/backend.env.example /etc/job-agent/backend.env
sudo install -m 600 /opt/job-agent/deploy/aws/caddy.env.example /etc/job-agent/caddy.env
sudoedit /etc/job-agent/backend.env   # replace every <placeholder>; don't echo secrets into the shell history
sudoedit /etc/job-agent/caddy.env     # SITE_ADDRESS=<elastic-ip>
```

**EC2 (`/etc/job-agent/backend.env`):**

| Variable | Value |
| --- | --- |
| `NODE_ENV`, `HOST`, `PORT`, `DATA_DIR` | fixed by `compose.yaml`: `production`, `0.0.0.0`, `8080`, `/data` |
| `APP_PASSWORD_HASH` | scrypt hash of your password |
| `SESSION_SECRET` | random, different from the proxy secret |
| `PROXY_SHARED_SECRET` | random; the same value as on Vercel |
| `TOKEN_ENCRYPTION_KEY` | 64 hex characters |
| `CLIENT_ORIGIN` | `https://<project>.vercel.app` |
| `ALLOWED_HOSTS` | `<elastic-ip>` |
| `AI_PROVIDER` / `AI_FALLBACK` | `none` / `none` |
| `EMAIL_SENDING` | `disabled` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | not set until Gmail is configured later |

**Vercel (Project → Settings → Environment Variables, Production, marked Sensitive):** `API_ORIGIN` =
`https://<elastic-ip>` and `PROXY_SHARED_SECRET`. Never name them `VITE_*`: that would put them in the browser bundle.

There is no `ALLOWED_ORIGINS` setting: `CLIENT_ORIGIN` is the one site allowed to make changes.

## 9. Start the backend

```bash
cd /opt/job-agent/deploy/aws
sudo docker compose up -d --build
sudo docker compose ps
sudo docker compose logs --tail 50
```

- `docker compose ps` should show only `0.0.0.0:443->443/tcp` published.
- The app logs `API listening`; Caddy logs that it obtained a certificate.

Migrations run automatically on the first start (empty database).

## 10. Vercel project

1. New project from the GitHub repository. The root directory is the **repository root**. `vercel.json` sets everything
   else:
   - install: `npm ci --workspace client --include-workspace-root`;
   - build: `npm run build --workspace client`;
   - output: `client/dist`;
   - the `/api/*` rewrite to the function (60 s max duration);
   - the SPA fallback to `index.html`.
2. Production Branch: the branch holding the reviewed deployment code (`main` once R1.3/R1.4 are merged).
3. Environment variables as in section 8, then deploy.
4. Vercel's Deployment Protection covers preview deployments by default. The production URL is public; the app's own
   sign-in protects it.

## 11. Verify the deployment (synthetic data only)

Keep Gmail disconnected and sending off throughout. Use made-up records (e.g. "Synthetic Co", `person@example.test`).

| Check | How | Expected |
| --- | --- | --- |
| Certificate | `curl -sI https://<elastic-ip>/api/health` from your computer | TLS succeeds with no `-k`; 401 |
| No proxy secret | the same request | **401 `PROXY_AUTH_REQUIRED`** |
| Other paths | `curl -s -o /dev/null -w '%{http_code}' https://<elastic-ip>/` | 404 |
| Closed ports | from your computer: `nc -vz <elastic-ip> 8080`, `80`, `2375` | refused or timed out |
| Login and logout | `https://<project>.vercel.app` | wrong password refused; right one signs in; sign out works |
| Session persistence | reload; restart the app (`sudo docker compose restart app`) | still signed in |
| Pages | Dashboard, Jobs, Contacts, Follow-ups, Analytics, Settings | load without errors |
| Resume | upload a synthetic resume under 4 MB, download it; try one over 4 MB | identical file; larger one refused with a message |
| Settings | AI provider, Gmail | "AI turned off on this server"; Gmail not connected; sending off |
| SQLite | `sudo docker compose exec -u node app node server/src/db/migrate.js check` | `Integrity: ok`, `journal: wal`, 0 pending, 0 missing |
| Container restart | `sudo docker compose restart` | data and session still there |
| Crash | `sudo kill -9 $(sudo docker inspect -f '{{.State.Pid}}' job-agent-app-1)` | the app restarts by itself within seconds |
| Reboot | `sudo reboot`, wait 1–2 min | both containers running; data and session still there |
| Backend down | `sudo docker compose stop app`, then use the site; `start app` afterwards | "not reachable right now"; nothing saved twice |
| Logs | `sudo docker compose logs \| grep -iE 'x-proxy-auth\|jsa_session=\|csrf'` | nothing |
| Bundle | search the deployed JS for the secret's first characters | not found |

## 12. Remove the synthetic records before importing real data

The validation data lives in the same environment, so clear it once you are satisfied:

1. Stop: `sudo docker compose down`.
2. Move the validation files aside:
   ```bash
   sudo mkdir /data/_validation && sudo sh -c 'mv /data/app.db* /data/sessions.json /data/uploads /data/_validation/'
   ```
   Keep `/data/backups` if you want; it holds only synthetic data.
3. Either import your data (section 14), or start empty with `sudo docker compose up -d`.
4. When the real data is verified, delete `/data/_validation`.

## 13. Day-to-day operations

- **Update the app:** back up first (section 15), copy or check out the new reviewed commit, then
  `sudo docker compose up -d --build`. Migrations run on start.
- **Database commands** run as the app user inside the container:
  ```bash
  sudo docker compose exec -u node app node server/src/db/migrate.js <status|check|backup|rollback:one ...>
  ```
  Run as root, they are refused, because files created by root would lock the app out of its own database.
- **Logs:** `sudo docker compose logs --tail 200`. They are capped at 3 × 10 MB per container, and contain no
  passwords, secrets, tokens, cookies or email contents.
- **Rotate a secret:** edit `/etc/job-agent/backend.env` (and Vercel for the proxy secret), then
  `sudo docker compose up -d`. Changing `SESSION_SECRET` signs everyone out. **Never change `TOKEN_ENCRYPTION_KEY`
  once Gmail is connected**: stored tokens would no longer decrypt.

## 14. Moving your local data to the server (procedure; not done yet)

Do this only after section 11 passes. Your local copy stays untouched until the server copy is verified. This
procedure has been rehearsed with synthetic data against the real container image.

1. **Stop the local backend.**
2. **Back up the database** with the SQLite backup API:
   ```bash
   npm run db:backup -- --out <transfer-folder>
   ```
   This writes a consistent copy, mode 600.
3. **Back up the resumes:**
   ```bash
   cd server/data/uploads
   tar -cf <transfer-folder>/uploads.tar resumes
   sha256sum resumes/* > <transfer-folder>/resumes.sha256
   ```
   Then save the local counts: `npm run db:check > <transfer-folder>/local-check.txt` (counts only, no contents).
4. **Keep your local `.env` privately.** The server needs the **same `TOKEN_ENCRYPTION_KEY`**: put it into
   `/etc/job-agent/backend.env` (section 8) before starting.
5. **Transfer securely** over SSH:
   ```bash
   scp -r <transfer-folder> ubuntu@<elastic-ip>:/tmp/jsa-import
   ```
   Never through the repository, a chat, email or a file-sharing link.
6. **Restore the database** with the app stopped:
   ```bash
   sudo docker compose down
   sudo cp /tmp/jsa-import/app-*-manual.db /data/app.db
   ```
   `/data` must not contain the synthetic files any more (section 12).
7. **Restore the resumes:**
   ```bash
   sudo mkdir -p /data/uploads
   sudo tar -xf /tmp/jsa-import/uploads.tar -C /data/uploads --no-same-owner
   ```
8. **Start**, then **check integrity**:
   ```bash
   sudo docker compose up -d
   sudo docker compose exec -u node app node server/src/db/migrate.js check
   ```
   The entrypoint fixes ownership and modes (700/600). Expect `Integrity: ok` and `0 missing`.
9. **Compare record counts** with `local-check.txt`. A table added by a newer migration may appear with 0.
10. **Compare resume checksums:**
    ```bash
    cd /data/uploads && sudo sha256sum -c /tmp/jsa-import/resumes.sha256
    ```
11. **Verify token decryption:** Settings → Gmail shows the saved account. If the key didn't match, the connection
    can't be used; nothing is sent.
12. **Migration status:** `migrate.js status` shows 0 pending. Pending migrations apply on start.
13. **Use the app:** sign in, open each page, download a resume. Then delete `/tmp/jsa-import`, and keep the local
    copy until you've used the server for a while.

Gmail sending stays off after the move. Turning it on (`EMAIL_SENDING=enabled`) is a separate, explicit decision.

## 15. Backup and recovery

| What | How | Where to keep it |
| --- | --- | --- |
| Database | `sudo docker compose exec -u node app node server/src/db/migrate.js backup` (online, consistent, mode 600) | `/data/backups/`, then copied off the server |
| Resumes | `sudo tar -C /data -cf /tmp/resumes-<date>.tar uploads` | with the database copy |
| Off-server copy | `scp ubuntu@<elastic-ip>:/data/backups/<file> .` and the tar, to an encrypted disk on your computer | never in the repository, email, chat or a public share |
| Whole volume | EC2 console → Volumes → `job-agent-data` → Create snapshot (encrypted). Stop the app first for a clean copy. | AWS; costs per GB-month; delete old snapshots |

Backups hold your real personal data: keep them only in private, encrypted places, and delete outdated ones.

- **Docker or container failure:**
  ```bash
  sudo systemctl status docker
  sudo docker compose up -d
  ```
  Data on `/data` is unaffected. If `/data` isn't mounted, `sudo mount -a`, then start Docker.
- **Instance failure:**
  1. Launch a new instance (section 5) in the same AZ.
  2. Detach the data volume from the old instance and attach it to the new one. If the volume itself is lost, create a
     volume from the latest snapshot.
  3. Mount it (section 6, steps 4–6; **don't format**) and re-associate the Elastic IP, so Vercel needs no change.
  4. Restore `/etc/job-agent/*` from your private copy, then start (section 9).
- **Restore the database from a backup:**
  1. Stop the app (`sudo docker compose down`).
  2. Move the current `app.db`, `app.db-wal` and `app.db-shm` *together* into a dated folder, because a WAL file belongs
     to its own database.
  3. Copy the backup in as `/data/app.db`, start, then run `check`.

  R1.1's rollback commands take a backup themselves before changing anything.
- **Roll back the app:** deploy the previous reviewed commit and `up -d --build`. If the newer version ran a migration,
  first preview `migrate.js rollback:batch` (it backs up before changing anything), or restore the backup taken before
  the update. For the frontend, use Vercel's Instant Rollback to the previous deployment.

## 16. Known limitations

- **One instance, no redundancy.** A reboot or deploy causes about a minute of downtime: GETs are retried once and
  writes are never retried.
- **IP-address certificates** are new and renew every few days. If renewal fails, the site stops working until it's
  fixed (section 3).
- **Port 443 is open to the internet** because Vercel Hobby has no fixed IPs. All protection is above the network layer.
- **Background tasks** run continuously on the server (it doesn't sleep), but a task cut short by a restart is
  recovered only if its type is safe to repeat.
- **AI is off**, and Gmail is unconnected, until you decide otherwise.
