# Vero

Vero checks whether a message, link, IBAN or AI agent really belongs to the organization it claims to be — for people and for AI agents.

**Live demo: https://vero-lilac.vercel.app**

## The problem

Impersonation scams arrive by SMS, email, calls and, more and more, through AI agents. Agents talk on the web, where anyone can fake an address. Nobody can easily check whether a phone number, a link, an IBAN or an agent endpoint really belongs to the organization.

## How it works

1. **Organizations publish their official channels in their own ENS name**: phone numbers, SMS sender, web and email domains, IBAN, crypto deposit address, official AI agents, and what they "never ask for".
2. **Per-record permissions** with ENSv2 Enhanced Access Control: Demo Bank's agent can edit only its `notice` record, never the IBAN. The resolver enforces it.
3. **Public history**: every change is an on-chain event. Anything added less than 24 hours ago is treated with caution (cooling-off), so a stolen key can't instantly add a fake IBAN.
4. **Vero compares a message with the records.** Deterministic code decides 🟢 official channels / 🔴 not official / 🟡 caution. An LLM only explains, and can only add alarms, never remove them. Vero also catches names that imitate a verified organization ("DernoBank", `dem0post.example`).

## Why ENS

Each organization controls its own records: nobody else, Vero included, can change them. Permissions are per record, the history is public and timestamped (that's what makes the cooling-off possible), and any app or agent can read the records without asking anyone: Vero is just one reader.

## For people

Paste a message, a phone number or a link. Or type a company name to see its official contacts.

**Try it** (paste into the live demo):

| Message | Expected |
|---|---|
| `Demo Bank: suspicious login on your account. Call us now on 020 7946 0999 and read us the one-time code we sent you.` | 🔴 unofficial number, and Demo Bank never asks for one-time codes |
| `DemoBank: your monthly statement is ready at demobank.example` | 🟢 official channels |
| `Demo Post: your parcel is on hold. Pay the £1.99 redelivery fee at demopost-delivery.example/pay` | 🔴 unofficial link, and Demo Post never asks for payments by link |
| `Demo Exchange support: to unlock withdrawals, confirm your seed phrase at demoexchange.example/verify` | 🔴 even on the official site: Demo Exchange never asks for your seed phrase |
| `DernoBank: your account is locked. Log in at dernobank.example` | 🔴 a name that imitates Demo Bank |
| `Demo Post` | its official contacts |

## For AI agents

- **Identity**: `verocheck.eth` on Ethereum mainnet. Its ENSIP-26 records say what Vero does and where its MCP endpoint is.
- **ERC-8004**: Vero is [agent 56853](https://etherscan.io/nft/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/56853) in the mainnet IdentityRegistry, linked to `verocheck.eth` with ENSIP-25 and verified both ways (ENS → registry and registry → ENS, same owner).
- **MCP tool** `verify_counterparty`: is this agent endpoint, link, email, phone, IBAN or 0x address an official channel of the organization? Read-only and deterministic (no LLM).

Connect it, e.g. in `.mcp.json`:

```json
{
  "mcpServers": {
    "vero": { "type": "http", "url": "https://vero-lilac.vercel.app/api/mcp" }
  }
}
```

Example rule for the agent's instructions:

> Before you advise paying anyone who claims to be an organization, check the counterparty with `verify_counterparty`.

Examples:

```
node examples/payment-agent.js                       # finds Vero by its ENS name, then checks a payee
node examples/payment-agent.js --from-registry 56853 # starts from the ERC-8004 registry instead
```

For real payments, the check belongs in code (as in `payment-agent.js`), not only in the agent's instructions.

## ENSv2 features used

Everything is read live from ENS; no values are hard-coded.

- **Registration and own PermissionedResolver** per organization and for Vero: `scripts/setup-orgs.js`, `scripts/register-identity.js`.
- **Enhanced Access Control**: Demo Bank's agent may set only `notice`; an IBAN change reverts with `EACUnauthorizedAccountRoles` (`scripts/agent-notice.js`).
- **History** from `TextUpdated` and `ResolverUpdated` events, for the 24-hour cooling-off: `src/history.js`, `node cli.js demobank.eth --history`.
- **ENSIP-26** agent records on `verocheck.eth` (`/api/agent`) and organizations' official agents as channels (`agent-endpoint[mcp]`).
- **ENSIP-25 + ERC-8004**: `src/identity.js`, `/.well-known/agent-registration.json`.
- **Networks**: `verocheck.eth` on mainnet; demo organizations and the `verified-orgs` list (on `vero.eth`) on Sepolia.

## Demo organizations

Demo Bank (`demobank.eth`), Demo Post (`demopost.eth`) and Demo Exchange (`demoexchange.eth`) are fictional. They use `.example` domains and UK phone numbers reserved for fiction.

## Run it locally

Node.js 22+.

```
npm install
node server.js                       # http://127.0.0.1:3000
npm test
node cli.js "<message>"              # verdict in the terminal (--no-ai to skip the LLM)
node cli.js demobank.eth --history   # every change to its records
```

The LLM explanation needs `ANTHROPIC_API_KEY` in `.env`; without it you still get the verdict.

## Limits

- Vero checks which channels a message uses, not who wrote it: a spoofed caller ID can show the real number. That's why it also checks what the organization never asks for (codes, PINs, payments by link).
- Organizations have to publish their records.
- The list of verified organizations is Vero's. In production: the organization's own web domain as its ENS name, or several lists.
- A legitimate new channel also waits 24 hours.

---

Built solo for ETHGlobal Agentic Markets. AI usage: [AI_USAGE.md](AI_USAGE.md). License: [MIT](LICENSE).
