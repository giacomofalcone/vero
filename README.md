# Vero

Check if a message really comes from who it claims to be.

Live demo: https://vero-lilac.vercel.app

Organizations publish their official channels (phone, email, IBAN…) in their ENS name. An AI agent compares a suspicious message against them.

## For AI agents

- ENS name: `verocheck.eth` (Ethereum mainnet). The demo organizations are on Sepolia.
- Its `agent-endpoint[mcp]` record (ENSIP-26) gives the MCP endpoint: https://vero-lilac.vercel.app/api/mcp
- Tool `verify_counterparty`: is this agent endpoint, link, email, phone, IBAN or 0x address an official channel of the organization? Read-only, deterministic. Example: `node examples/payment-agent.js`
- ERC-8004: Vero is [agent 56853](https://etherscan.io/nft/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/56853) in the IdentityRegistry on mainnet, linked to `verocheck.eth` with ENSIP-25 and checked both ways (`node examples/payment-agent.js --from-registry 56853`).

Built on ENSv2 (Vero's name on mainnet, demo organizations on Sepolia) for ETHGlobal Agentic Markets.
