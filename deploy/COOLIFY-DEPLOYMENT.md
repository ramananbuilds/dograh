# Coolify Deployment — Full Stack + Auto-Deploy

Everything runs on Coolify: **api, ui, postgres, redis, minio, coturn, nginx**.
You reach it from your local machine over HTTPS. There is no local backend.

Push to `deploy` → GitHub Actions pings Coolify → Coolify pulls that commit,
rebuilds, and rolls out.

```
   your laptop                    Coolify server
 ┌──────────────┐            ┌─────────────────────────────┐
 │  browser  ───┼──── HTTPS ─►│  nginx / Traefik  :443      │
 └──────────────┘            │    ├── api      :8000       │
                             │    ├── ui       :3010       │
                             │    ├── postgres (internal)  │
                             │    ├── redis    (internal)  │
                             │    ├── minio    :9000       │
                             │    └── coturn   :3478 UDP   │
                             └─────────────────────────────┘
```

---

## Part 1 — One-time Coolify setup

### 1.1 Point Coolify at the repo

Your Coolify project (`dograh`):

- **New Resource → Docker Compose**
- Repository: `ramananbuilds/dograh` (your fork)
- **Build Pack:** `docker-compose`
- **Compose file:** `docker-compose.yaml` (repo root)

### 1.2 Enable submodules — non-negotiable

`api/Dockerfile` binds `pipecat/` at build time:

```dockerfile
RUN --mount=type=bind,source=pipecat,target=/tmp/pipecat,rw \
    uv pip install '/tmp/pipecat[...]'
```

If Coolify doesn't check out submodules, the API build fails on a missing path.
In the resource's **Git** settings, turn on *"Pull submodules"* (or equivalent).

### 1.3 Watch the right branch

Coolify clones the branch configured in its Git settings. This must be the same
branch the workflow fires on — **`deploy`**.

If Coolify watches `main` but the workflow fires on `deploy`, Coolify will
happily redeploy the *old* `main` commit and it'll look like nothing happened.

### 1.4 Environment variables

Set in Coolify's env panel, never in the repo:

| Variable | Value | Notes |
|---|---|---|
| `PUBLIC_HOST` | `your-domain.com` | Public origin |
| `PUBLIC_BASE_URL` | `https://your-domain.com` | Used to derive `MINIO_PUBLIC_ENDPOINT`, `TURN_HOST` |
| `POSTGRES_PASSWORD` | strong random | |
| `REDIS_PASSWORD` | strong random | |
| `OSS_JWT_SECRET` | strong random | **Required** — compose uses `:?` and refuses to start without it |
| `TURN_SECRET` | strong random | WebRTC media |
| `AUTH_PROVIDER` | `local` or `stack` | `local` = email/password |
| `DOGRAH_DEVOPS_SECRET` | strong random | |
| `ENVIRONMENT` | `production` | Correct ICE-candidate filtering |

### 1.5 Images

`docker-compose.yaml` pulls prebuilt images:

```yaml
api:  image: ${REGISTRY:-dograhai}/dograh-api:latest
ui:   image: ${REGISTRY:-dograhai}/dograh-ui:latest
```

Two paths:

- **Keep `:latest`** — Coolify pulls whatever's newest on Docker Hub. Simple, but
  you don't control what "latest" is at deploy time.
- **Build from source** — set `REGISTRY` to your own and build in Coolify, or
  pin explicit version tags. More control, more setup.

If your fork is private, Coolify also needs registry credentials to pull
`dograhai/*`, or you push your own images.

### 1.6 Firewall for WebRTC

Voice audio is UDP and cannot traverse an HTTP proxy. Open on the Coolify host:

- **UDP + TCP 3478**, **5349**
- **UDP 49152–49200**

Miss this and calls connect with no audio — the most common "it half works."

---

## Part 2 — Auto-deploy

### 2.1 Secrets

Repo → Settings → Secrets and variables → Actions:

| Secret | Value |
|---|---|
| `COOLIFY_DEPLOY_WEBHOOK` | Coolify → resource → **Deploy Webhook** |
| `COOLIFY_URL` | `https://coolify.your-domain.com` |
| `COOLIFY_API_TOKEN` | Coolify → Settings → API Tokens |

Set **either** the webhook **or** both URL + token. Webhook wins if both exist.

The webhook is better: scoped to one resource, independently revocable, and it
triggers exactly what the Coolify UI's Deploy button triggers. An API token can
touch every resource in the instance.

### 2.2 The workflow

`.github/workflows/deploy-coolify.yml` fires on push to `deploy`.

```bash
git checkout -b deploy
git push -u origin deploy
```

Change `on.push.branches` if you want a different branch. Using `main` works but
means every merge to main ships.

### 2.3 What happens

1. You push to `deploy`
2. GitHub Actions calls the Coolify webhook
3. Coolify pulls that commit, rebuilds, rolls out
4. The workflow returns immediately — **it does not wait for the rollout**

Watch the build in Coolify's UI. The GitHub run summary records which commit and
branch went out.

### 2.4 Failure handling

The workflow uses `--fail-with-body` rather than `--fail`, so a bad token shows
Coolify's actual JSON error instead of `curl: (22)`. It also refuses to run with
nothing configured rather than silently no-op'ing.

---

## Part 3 — Reaching it locally

No local backend. Just the browser:

```
https://your-domain.com
```

If you want to run the UI locally against the remote API (faster frontend
iteration):

```bash
cd ui
cp .env.development.local.example .env.development.local
# edit BACKEND_URL=https://your-domain.com
npm install && npm run dev
```

> Leave `NEXT_PUBLIC_BACKEND_URL` **empty**. The browser calls your local Next
> server same-origin, which proxies to `BACKEND_URL` server-side — that avoids
> cross-origin cookie issues entirely.

Verify the API is up:

```bash
curl -s https://your-domain.com/api/v1/health
```

---

## Part 4 — Day-to-day

| Task | Where |
|---|---|
| Ship anything | push to `deploy` |
| Read logs | Coolify → resource → Logs |
| Env vars | Coolify env panel |
| Restart | Coolify → Restart |
| Full UI dev | `cd ui && npm run dev` |
| Regenerate API client | `cd ui && npm run generate-client` |

### Branch model

Pairs with [REBRAND-AND-UPSTREAM-STRATEGY.md](../REBRAND-AND-UPSTREAM-STRATEGY.md):

```
main      → tracks upstream/main
product   → your work
deploy    → what Coolify builds
```

Merge `main → product → deploy` when shipping.

---

## Troubleshooting

**Deploy runs but nothing changes**
Coolify is watching a different branch than the workflow fires on. Check the
resource's Git settings — it must track `deploy`.

**Coolify can't fetch the repo**
Fork is private. Add a GitHub App or deploy key in Coolify's Git settings, or
make the repo public.

**API build fails on missing `pipecat`**
Submodules not checked out. Enable *"Pull submodules"* in Git settings.

**`OSS_JWT_SECRET` error**
Expected — compose uses `${OSS_JWT_SECRET:?...}` and refuses to start without it.
Set it in the env panel.

**Calls connect, no audio**
TURN or firewall. Verify UDP 3478 and 49152–49200 open, and `PUBLIC_BASE_URL`
set correctly so `TURN_HOST` resolves to a reachable address.

**Build OOMs**
UI build needs `--max-old-space-size=6144`; the API build is heavier. Give the
Coolify host enough RAM or add swap.

**Registry pull denied**
`dograhai/*` images are private or you're pulling from Docker Hub without
credentials. Either add registry creds in Coolify or push your own images and
set `REGISTRY`.