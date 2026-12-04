// Vercel function: GET /api/health (the handler lives in src/api.js, shared with server.js).
import { handleHealth } from '../src/api.js'

export function GET() {
  return handleHealth()
}
