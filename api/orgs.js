// Vercel function: GET /api/orgs (the handler lives in src/api.js, shared with server.js).
import { handleOrgs } from '../src/api.js'

export function GET() {
  return handleOrgs()
}
