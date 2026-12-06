# AI usage

- Claude (Anthropic): brainstorming, ENS research, writing code.
- Claude Code (Anthropic): writes the code in this repo, one small step at a time, following the spec in [CLAUDE.md](CLAUDE.md). Every change is reviewed and approved by hand; commits are made by me.

## Log
- Dec 3: registered vero.eth on Sepolia, created the repo.
- Dec 4: bricks 1–7 done (ENS reading, demo organizations, verdict, LLM, web page, live on Vercel). Claude (app) for idea, plan, design and review; Claude Code for writing the code, every change approved by me.
- Dec 5: bricks 8–10 done (MCP tool and ENSIP-26 agent records, per-record delegation to Demo Bank's agent with Enhanced Access Control, records history with a 24-hour cooling-off for new channels). Registered verocheck.eth on Ethereum mainnet with our own script instead of the ENS app, which asked to sign a "Smart Sessions" permission with a SUDO policy that never expires: rehearsed on Sepolia first, then the script's key gave up all its powers. Brick 11: Vero registered as ERC-8004 agent 56853 on mainnet and linked to verocheck.eth with ENSIP-25, signed with Rabby from a local owner page. Then the official contacts card, recognition of names that imitate a verified organization, and the final README. Claude Code was also used as a test AI agent connected to Vero's MCP tool.
- Dec 6: fixes from testing the demo with tricky messages, written by Claude Code with every change approved by me: a negation hides a request only when it governs it ("don't forget to read us the code" is a request), a one-time code sent to the reader is not a request, the sender or the first organization named wins when a message names several, a request for secrets the organization doesn't list in never-asks is never green, and the AI explanation no longer contradicts itself when the only problem is a forbidden request. New: the list of organizations Vero can check (`/api/orgs`, read live from verified-orgs).
