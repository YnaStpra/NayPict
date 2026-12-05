# Load Balancer & Multi-Instance Guide

This repository includes a Docker Compose + Nginx configuration (`docker-compose.yml`, `nginx/nginx.conf`, and `nginx/conf.d/`) for running multiple stateless NayPict instances behind a reverse proxy.

## Architecture Overview

- **`load-balancer`**: `nginx:1.27-alpine` listening on port `80` and forwarding traffic to upstream app containers.
- **App instances (`app1`, `app2`, `app3`)**: Next.js + Hono servers listening on port `8082` inside `naypict-net`, monitored via `/api/health`.
- **Shared state**: Multi-instance deployments must use a shared PostgreSQL database (`DATABASE_URL`, with optional `DATABASE_READ_URL`), shared object storage (S3 / R2 rather than container-local disk), and consistent secrets (`JWT_SECRET`, `DOWNLOAD_SIGNING_SECRET`, `MEDIA_GATEWAY_SECRET`).

## Key Environment Variables

- `TRUST_PROXY_HEADERS=true`: Required behind Nginx or another trusted reverse proxy so rate limiting and visitor analytics read client IPs accurately.
- `ENABLE_CRON=true` / `false`: Set `ENABLE_CRON=true` on **one** primary instance (`app1` in `docker-compose.yml`) and `ENABLE_CRON=false` on replicas (`app2`, `app3`) so scheduled cleanup jobs run only once.
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`): Recommended for distributed rate limiting and lockout counters shared across replicas.
- `DATABASE_READ_URL`: Optional PostgreSQL read replica URL used by `src/server/infra/db.ts`.

## Nginx Upload & Connection Settings

`nginx/nginx.conf` configures settings aligned with the media upload flow:

- `client_max_body_size 250M;` and `client_body_buffer_size 128k;`
- `keepalive_timeout 65;` and gzip compression enabled for JSON/HTML/JS/CSS/SVG responses
- `rt=$request_time` / `urt=$upstream_response_time` access logs for diagnosing upstream latency

Make sure any edge proxy in front of Nginx (such as Cloudflare) also permits large direct/chunked uploads without timing out prematurely.

## Verification

1. Ensure `.env` has shared PostgreSQL and object storage credentials configured.
2. Build and launch the stack:

   ```bash
   docker compose up -d --build
   ```

3. Verify upstream health and single-cron startup in container logs:

   ```bash
   docker compose ps
   docker compose logs -f app1 app2 app3
   ```
