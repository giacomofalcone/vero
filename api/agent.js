// Vercel function: GET /api/agent (the handler lives in src/api.js, shared with server.js).
import { handleAgent } from '../src/api.js'

export function GET() {
  return handleAgent()
}
