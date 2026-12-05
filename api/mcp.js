// Vercel function: POST /api/mcp, the MCP server for agents (the handler lives in src/mcp.js, shared with server.js).
import { handleMcp } from '../src/mcp.js'

export function POST(request) {
  return handleMcp(request)
}
