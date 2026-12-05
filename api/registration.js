// Vercel function: GET /api/registration, served at /.well-known/agent-registration.json
// through the rewrite in vercel.json (the handler lives in src/api.js, shared with server.js).
import { handleRegistration } from '../src/api.js'

export function GET() {
  return handleRegistration()
}
