# Deploying kiko to Railway

kiko ships as a self-contained Docker image (multi-stage, non-root `node` user)
and stores its state in a single SQLite database. On [Railway](https://railway.com)
that maps to **one service, built from the `Dockerfile`, with a persistent volume
for the database and a single replica**. This guide covers the full setup.

> Why these choices: SQLite is a single-writer embedded database **and kiko's
> pipeline run lock is in-process (in-memory)**, so running more than one
> instance is **unsupported and unsafe** — a second replica shares neither the
> lock nor the database file, so concurrent runs would race and corrupt state.
> The service must therefore run as exactly **one replica** with a **persistent
> volume**; horizontal scaling and an ephemeral filesystem are not compatible.
> The repo is wired for this: [`railway.json`](https://github.com/IvanBBaev/kiko/blob/main/railway.json)
> pins the Dockerfile builder, the `/health` healthcheck and `numReplicas: 1`.

## Prerequisites

- A Railway account and either the GitHub repo connected to Railway, or the
  [Railway CLI](https://docs.railway.com/guides/cli) (`npm i -g @railway/cli`).
- An `ANTHROPIC_API_KEY` if you want digests synthesized (`SYNTHESIS_MODE=anthropic`,
  the default). With `SYNTHESIS_MODE=none` the service ingests only and needs no key.

## 1. Create the service

**From GitHub (recommended):** New Project → Deploy from GitHub repo → pick `kiko`.
Railway reads [`railway.json`](https://github.com/IvanBBaev/kiko/blob/main/railway.json)
and builds from the `Dockerfile`.

**From the CLI:** `railway init`, then `railway up` from the repo root.

## 2. Add a persistent volume

The SQLite file must survive redeploys. In the service → **Volumes → New Volume**:

- **Mount path:** `/app/data`

That matches the image's `WORKDIR=/app` and the default `DB_PATH=./data/kiko.db`,
so the database lands on the volume with no extra config. (You may also set
`DB_PATH=/app/data/kiko.db` explicitly for clarity.)

## 3. Set environment variables

In the service → **Variables**:

| Variable            | Value                | Why                                                                                                                                                                                                                                |
| ------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY` | `sk-ant-…`           | Required for `SYNTHESIS_MODE=anthropic` (the default). Omit only if you run `SYNTHESIS_MODE=none`.                                                                                                                                 |
| `TRUST_PROXY`       | `true`               | The service sits behind Railway's edge proxy; this lets the rate limiter key on the real client IP from `X-Forwarded-For` instead of collapsing all traffic onto the proxy's IP.                                                   |
| `API_TOKEN`         | a long random secret | **Required on a public bind.** The server refuses to start when bound to a non-loopback host without it (fail-closed), so the publish / edit / regenerate / pipeline-run endpoints are never left unauthenticated on a public URL. |

`PORT` is **injected by Railway** — do not set it. The server already reads
`process.env.PORT` and listens on `0.0.0.0`.

Optional knobs (see [`.env.example`](https://github.com/IvanBBaev/kiko/blob/main/.env.example)
for the full list): `PIPELINE_TZ`
(e.g. `Europe/Sofia`), `PIPELINE_CRON`, `CORS_ORIGINS`, `PUBLIC_SITE_URL`,
`SYNTHESIS_MODE`, `POSTS_LANGUAGE`, `LLM_EFFORT`, `WEBHOOK_URL`.

> **Volume ownership is handled by the image — do _not_ set `RAILWAY_RUN_UID=0`.**
> Railway mounts the persistent volume owned by root. The container starts as
> root for the sole purpose of `chown`ing `/app/data` to the `node` user in its
> entrypoint, then drops privileges with `gosu` before running the app — so the
> process itself never runs as root while SQLite can still write the volume. This
> replaces the old `RAILWAY_RUN_UID=0` workaround (which ran the _whole_ container
> as root). Only fall back to `RAILWAY_RUN_UID=0` if a future platform change
> breaks the entrypoint's `chown`, and treat it as a last resort — it trades the
> non-root hardening for a writable mount.

## 4. Deploy and verify the healthcheck

Deploy. Railway waits for `GET /health` to return `200` (set in `railway.json`)
before routing traffic. On first boot the server creates the schema, sweeps any
interrupted runs and starts the croner scheduler.

Watch the logs — with an empty registry you'll see a warning that there are 0
enabled sources. That's expected until you seed (next step).

## 5. Seed the source registry (one-time)

The database starts empty, so ingestion has nothing to fetch. Seed the curated
starter feeds **inside the running container** — the production image was pruned
of dev dependencies (`tsx` is gone), so use the compiled CLI under `dist/`, not
`npm run`:

```bash
node dist/cli/sources.js seed
```

Run it via `railway ssh` (Service → Settings → enable SSH) or a one-off command
from the Railway dashboard. Grow the set later the same way, e.g.
`node dist/cli/sources.js import <feeds.opml>`.

> `railway run npm run sources:seed` does **not** work here: `railway run`
> executes locally with Railway's env vars, so it would write to a local SQLite
> file, not the volume in the deployed container.

Verify: `GET /api/news` returns items after the next ingest (or trigger one with
`POST /api/pipeline/run`, authenticated with `API_TOKEN`).

## 6. Expose a public domain

Service → **Settings → Networking → Generate Domain** (or attach a custom
domain). Set `PUBLIC_SITE_URL` to it if you want absolute links in `/feed.xml`.

## Operations

- **Single replica only — horizontal scaling is unsupported and unsafe.** SQLite
  is single-writer and the pipeline run lock is in-process (in-memory), so a
  second instance shares neither the lock nor the database and would race
  concurrent runs into corrupt state. Never scale this service horizontally.
  `railway.json` pins `numReplicas: 1`.
- **Backups.** `node dist/cli/backup.js` writes an online SQLite backup into
  `/app/data/backups/` — on the volume, so it survives redeploys. Run it on a
  schedule via the [`schedule`](https://docs.railway.com/reference/cron-jobs)
  feature or an external trigger hitting a one-off command.
- **Scheduler.** The pipeline runs in-process via croner on `PIPELINE_CRON`
  (default `0 7 * * *`); set `PIPELINE_TZ` so the cron fires in your timezone.
  A catch-up run fires on boot if the last run is overdue (`CATCH_UP_HOURS`).
- **Logs.** `LOG_LEVEL` (default `info`); structured pino JSON, readable in
  Railway's log viewer.
