<div align="center">
  <a href="https://www.naypict.my.id">
    <img src="docs/images/logo.png" width="96" height="96" alt="NayPict logo" />
  </a>
  <h1>NayPict</h1>
  <p>
    Self-hosted photo and video gallery built with Next.js 16, Hono, Drizzle ORM, PostgreSQL, and S3-compatible object storage.
  </p>
  <p>
    <a href="https://www.naypict.my.id">Live Demo</a>
    ·
    <a href="#highlights">Highlights</a>
    ·
    <a href="#installation">Installation</a>
    ·
    <a href="#deployment">Deployment</a>
    ·
    <a href="#environment-variables">Configuration</a>
  </p>
  <p>
    <a href="https://www.naypict.my.id"><img src="https://img.shields.io/badge/demo-naypict.my.id-0ea5e9?style=flat-square" alt="Live demo" /></a>
    <img src="https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js 16" />
    <img src="https://img.shields.io/badge/React-19-0284c7?style=flat-square&logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/PostgreSQL-Neon%20%2F%20Drizzle-16a34a?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
    <img src="https://img.shields.io/badge/Storage-Cloudflare%20R2%20%2F%20S3-f97316?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare R2" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-4f46e5?style=flat-square" alt="AGPL-3.0 License" /></a>
  </p>
</div>

NayPict is a self-hosted media archive for organizing, browsing, and sharing personal photos and videos under your own domain. It keeps media files in private object storage buckets, serves public previews through an allowlisted edge gateway or same-origin proxy, and protects admin operations with passkeys, TOTP two-factor authentication, and Sudo Mode confirmation.

## Highlights

### 1. Spatial Landing Canvas (`/`)

<p align="center">
  <img src="docs/images/feature-landing.jpg" width="100%" alt="NayPict spatial landing canvas showing floating photo frames and bottom navigation dock" />
</p>

The home route opens on an interactive canvas of priority photos alongside a live item counter and a floating bottom dock. Visitors can open any frame directly into the fullscreen viewer, toggle interface chrome for distraction-free browsing, or jump to `/photos`, `/albums`, and `/map`.

### 2. Masonry Gallery Feed & On This Day (`/photos`)

<p align="center">
  <img src="docs/images/feature-gallery.jpg" width="100%" alt="NayPict gallery view with On This Day memories strip, category filters, and masonry photo and video grid" />
</p>

- Responsive masonry layout with ThumbHash placeholders decoded immediately before full thumbnails finish loading.
- Collapsible "On This Day" banner surfacing photos captured on the current date in previous years.
- Instant filters for media type (`All`, `Videos`), capture date, proximity (`Nearby`), sort order, and grid density.
- Hover and touch video previews with duration badges, plus a fullscreen lightbox featuring EXIF telemetry, comments, reactions, and downloadable story cards.
- Collapsible navigation sidebar with Dark/Light mode, Eco Mode, keyboard shortcut help, PWA installation, and localized English (`en`) / Simplified Chinese (`zh`) UI negotiation.

### 3. Interactive Geographic Media Map (`/map`)

<p align="center">
  <img src="docs/images/feature-map.jpg" width="100%" alt="NayPict interactive media map clustering geotagged photos and videos over a Satellite Hybrid layer" />
</p>

- Clusters geotagged photos and videos across 6 map layers: Google Streets, Satellite Hybrid, Topographic, OpenStreetMap, CartoDB Voyager, and CartoDB Dark, with automatic subdomain rotation and CDN fallback when tiles fail to load.
- Filters markers by album or capture timeline, sorts spots by distance from the viewer's location, and assigns GPS coordinates to untagged media from the admin panel.
- Keeps exact GPS coordinates redacted from public responses when location privacy mode is enabled.

## Additional capabilities

- Album management with custom cover selection and manual item ordering, paired with an isolated admin archive (`/archive`) and recoverable trash (`/trash`) with scheduled cleanup.
- Browser-side video metadata extraction and WebCodecs 720p compression via Mediabunny (with native canvas fallback), server-side Sharp derivative generation, EXIF parsing (`exifr` and `exiftool-vendored`), and hash-based duplicate grouping (`/duplicates`).
- Security controls covering JWT sessions with idle timeout, WebAuthn passkeys, encrypted TOTP two-factor secrets, Sudo Mode confirmation for destructive actions, optional Cloudflare Turnstile verification, strict CSP/security headers, and origin/CSRF validation.
- Admin console for media inventory management (`/admin/photos`), visitor analytics and telemetry (`/admin/analytics`), view/reaction insights (`/admin/insights`), storage orphan cleanup (`/admin/cleaner`), comment moderation (`/comments`), and encrypted database backups.

## Tech stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack), React 19, TypeScript 5 |
| Styling & UI | Tailwind CSS v4, Radix UI, Framer Motion, Masonic, Recharts |
| API | Hono mounted under `/api` |
| Database | PostgreSQL (Neon Serverless + optional read replica) with Drizzle ORM |
| Storage | S3-compatible object storage / Cloudflare R2 via AWS SDK v3 |
| Media processing | Sharp, Mediabunny (WebCodecs), ThumbHash, exifr, exiftool-vendored |
| Maps & telemetry | Leaflet, OpenStreetMap / Google / CartoDB tile layers |
| Rate limiting & cache | Upstash Redis REST / Vercel KV, with database cache fallback |

## Installation

### Prerequisites

- Node.js `20.9+` (Node 22 LTS recommended)
- `pnpm` `9.15.4` (managed cleanly via `corepack enable`)
- A PostgreSQL database (for example [Neon](https://neon.tech))
- An S3-compatible bucket (for example [Cloudflare R2](https://www.cloudflare.com/developer-platform/products/r2/))

### 1. Clone and install dependencies

```bash
git clone https://github.com/YnaStpra/NayPict.git
cd NayPict
corepack enable
pnpm install --frozen-lockfile
```

### 2. Configure environment variables

Copy the example environment file and fill in your credentials:

```bash
cp .env.example .env
```

Generate a random secret for `JWT_SECRET`:

```bash
openssl rand -base64 32
```

Update `.env` with your minimum required values:

```env
NODE_ENV=development
TITLE=NayPict
APP_URL=http://localhost:3000

DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
JWT_SECRET=your_generated_32_byte_secret

ADMIN=admin
PASSWORD=choose_a_strong_password

STORAGE_PROVIDER=r2
R2_ACCOUNT_ID=your_account_id
R2_ACCESS_KEY_ID=your_access_key_id
R2_SECRET_ACCESS_KEY=your_secret_access_key
R2_BUCKET_NAME=your_bucket_name
R2_MEDIA_GATEWAY_URL=https://your-worker.your-subdomain.workers.dev
```

Keep direct public bucket access (`r2.dev` or direct custom domains) disabled on your R2 bucket. Original files should only be served through NayPict's authenticated `/media/...` route, while public thumbnails and previews go through the Worker gateway.

### 3. Apply database migrations and start the app

```bash
pnpm db:migrate
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000), sign in at `/login` with the `ADMIN` and `PASSWORD` values from `.env`, then verify your object storage configuration under **Storage Settings** (`/storage`).

## Deployment

### Vercel + Neon PostgreSQL + Cloudflare R2

1. Deploy the derivative-only media Worker from [workers/media-gateway/README.md](workers/media-gateway/README.md) so public requests only reach `previews/` and `thumbnails/` while `originals/` returns `404`.
2. Run `pnpm db:migrate` against your production Neon database and commit the `drizzle/` directory.
3. Import the repository into Vercel with default Next.js build settings (`pnpm build` skips local precompression automatically when `VERCEL` is set) and configure your environment variables. Vercel Cron runs `/api/cron/cleanup` daily according to `vercel.json`.

See [DEPLOYMENT.md](DEPLOYMENT.md) for the step-by-step production checklist and troubleshooting notes.

### Docker Compose + Nginx (Multi-instance)

This repository includes `Dockerfile`, `docker-compose.yml`, and Nginx configuration under `nginx/` to run three stateless application containers (`app1`, `app2`, `app3`) behind `nginx:1.27-alpine`.

```bash
cp .env.example .env
# Fill in shared PostgreSQL, S3/R2, Redis, and secret values
docker compose up -d --build
docker compose ps
```

In multi-instance deployments, keep `ENABLE_CRON=true` on a single container (`app1`), set `TRUST_PROXY_HEADERS=true`, and configure `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` so rate limiting and lockouts stay shared across workers. Read [docs/LOAD_BALANCER_GUIDE.md](docs/LOAD_BALANCER_GUIDE.md) for full details.

## Scripts

| Command | Description |
|---|---|
| `pnpm dev` | Start the Next.js development server |
| `pnpm build` | Build the production app and run `scripts/precompress.mjs` outside Vercel |
| `pnpm start` | Start the production Next.js server |
| `pnpm lint` | Run ESLint across the repository |
| `pnpm db:generate` | Generate Drizzle PostgreSQL migrations from `src/server/entity` |
| `pnpm db:migrate` | Apply pending database migrations |
| `pnpm test:security` | Run the Node security test suite (`tests/security/*.test.ts`) |
| `pnpm test:e2e` | Run Playwright end-to-end tests |
| `pnpm audit:check` | Check production dependencies for critical advisories |

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `TITLE` | Optional | Application name shown in page metadata and shell UI (default `NayPict`) |
| `APP_URL` | Required | Canonical application origin for CORS, WebAuthn RP, and links |
| `DATABASE_URL` | Required | Primary PostgreSQL connection string |
| `DATABASE_READ_URL` | Optional | PostgreSQL read replica connection string |
| `JWT_SECRET` | Required | Master signing secret for session cookies and fallback key derivation |
| `TOTP_ENCRYPTION_KEY` | Optional | Dedicated key for encrypting 2FA secrets at rest |
| `STORAGE_ENCRYPTION_KEY` | Optional | Dedicated key for encrypting storage credentials at rest |
| `BACKUP_ENCRYPTION_KEY` | Optional | Master encryption key for exported database backups |
| `CRON_SECRET` | Optional | Bearer secret protecting `/api/cron/cleanup` in production |
| `ADMIN` / `PASSWORD` | Required on first boot | Initial administrator account seeded into the database |
| `STORAGE_PROVIDER` / `R2_*` | Required for R2 | Cloudflare R2 / S3 bucket credentials and `R2_MEDIA_GATEWAY_URL` |
| `UPSTASH_REDIS_REST_URL` / `TOKEN` | Optional | Shared REST cache and rate-limit store (also supports `KV_REST_API_*`) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Optional | Cloudflare Turnstile protection for login and comments |
| `TRUST_PROXY_HEADERS` | Optional | Set `true` behind Nginx or another trusted reverse proxy |
| `ENABLE_CRON` | Optional | Set `true` on one container only when running Docker replicas |

## Contributing and security checks

Before opening a pull request against `main` or `develop`, regenerate `pnpm-lock.yaml` if dependencies changed (`pnpm install`) so CI and Vercel `--frozen-lockfile` builds stay green, and run:

```bash
pnpm install --frozen-lockfile
pnpm test:security
npx tsc --noEmit
```

GitHub Actions automatically verifies these checks in [.github/workflows/ci-security.yml](.github/workflows/ci-security.yml).

## License

Licensed under the [AGPL-3.0 License](LICENSE).
