// Vercel function: POST /api/check (the handler lives in src/api.js, shared with server.js).
import { handleCheck } from '../src/api.js'

export const POST = handleCheck
