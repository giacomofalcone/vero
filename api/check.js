// Vercel function: POST /api/check (the handler lives in src/api.js, shared with server.js).
import { handleCheck } from '../src/api.js'

export function POST(request) {
  return handleCheck(request)
}
