# NayPict

Self-hosted photo and video gallery built with Next.js App Router, Hono, Drizzle ORM, Tailwind CSS, and S3-compatible object storage.

## Features

- **Public gallery & landing page**: Responsive masonry grid with ThumbHash placeholders, category/date filters, "On This Day" memories, and fullscreen media lightbox with EXIF inspector, comments, reactions, and downloadable story cards.
- **Interactive map explorer**: Leaflet photo map clustering geotagged shots while keeping public GPS coordinates redacted when configured.
- **Albums, archive, and trash**: Public albums with custom cover selection and manual ordering, isolated admin archive, and recoverable trash with configurable scheduled cleanup.
- **Media pipeline**: Client-side image compression, FFmpeg/canvas video compression, EXIF parsing, duplicate detection, and local or S3/Cloudflare R2 storage management.
- **Security & authentication**: JWT sessions with idle timeout, WebAuthn passkeys, TOTP two-factor authentication, Sudo Mode for destructive admin actions, Cloudflare Turnstile captcha support, CSP/security headers, and origin/CSRF checks.
- **Admin console**: Media inventory table/grid, storage orphan cleaner, visitor analytics & telemetry, view/reaction insights, encrypted database backups, and comment moderation.
- **Internationalization**: Automatic English (`en`) and Simplified Chinese (`zh`) negotiation via `NEXT_LOCALE` cookie and `Accept-Language`.

## Stack

- **Framework**: Next.js 16, React 19, TypeScript
- **API**: Hono (mounted under `/api`)
- **Database**: SQLite (local/Docker) or PostgreSQL (including Neon + optional read replica) via Drizzle ORM
- **Storage**: Local disk or S3-compatible object storage / Cloudflare R2 (with optional Worker gateway)
- **Caching / Rate Limiting**: Optional Upstash Redis / Vercel KV REST backend

## Quick Start

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Create `.env` from `.env.example` and configure at minimum `JWT_SECRET`, `ADMIN`, `PASSWORD`, and database/storage settings:

   ```bash
   cp .env.example .env
   ```

3. Push or run database migrations and start the development server:

   ```bash
   pnpm db:migrate
   pnpm dev
   ```

## Scripts

- `pnpm dev`: Start local development server
- `pnpm build`: Build production bundle and precompress static assets (`scripts/precompress.mjs`)
- `pnpm start`: Start production server
- `pnpm lint`: Run ESLint
- `pnpm db:generate`: Generate Drizzle migrations
- `pnpm db:migrate`: Apply Drizzle migrations
- `pnpm test:security`: Run the Node security test suite (`tests/security/*.test.ts`)
- `pnpm test:e2e`: Run Playwright end-to-end tests

## Multi-Instance Deployment

For load-balanced deployments across multiple containers (Nginx + Docker Compose), see [docs/LOAD_BALANCER_GUIDE.md](docs/LOAD_BALANCER_GUIDE.md) and [DEPLOYMENT.md](DEPLOYMENT.md).
