import { app } from '@/server/server'

// This route adapter forwards supported API methods to the configured Hono application.

export const runtime = 'nodejs'

// Forward a Next.js route request to the singleton Hono application instance.
const handler = (req: Request) => app.fetch(req)

export const GET = handler
export const POST = handler
export const OPTIONS = handler
