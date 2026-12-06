# CLAUDE.md — Vero

Guidance for Claude Code in this repository. Read all of it before doing anything.

## 1. How to work with Giacomo

- Giacomo builds this project solo for a hackathon. He knows blockchain well (MSc FinTech, Rust research on Bitcoin); explain the web/JavaScript parts simply.
- **Talk to him in Italian.** Simple words, short answers. Big picture first, details only if he asks.
- **One brick at a time** (see §7). Don't build ahead, and don't add features that aren't in the plan without asking.
- Before writing code for a brick, explain in 2–3 lines what it does and which files it touches. After it, tell him exactly how to try it: the command and what he should see.
- Every brick is part of the final product. No throwaway prototypes, no "we'll rewrite it later".
- Keep files small and readable. Code, comments and commit messages in English (public repo).
- Keep README.md short. Add things only when they're needed.
- Giacomo makes the commits himself. At the end of each brick, suggest a short commit message. Commit only if he asks.
- He wants to see every change before it's applied (manual edit approval).

## 2. The idea

**Problem.** Impersonation scams. Someone pretends to be your bank, a courier, a supplier or a support agent — by SMS, call, email, chat, and more and more through AI agents. They copy names, logos and tone perfectly. The victim can't easily check whether a phone number, a link, an email or an IBAN really belongs to that organization: every organization lists its real channels somewhere different, if at all.

**Solution.**
1. **Organizations publish their official channels in their own ENS name**, as text records: phone numbers, SMS sender IDs, web and email domains, IBANs, social handles, their official AI agents, and a "we will never ask you for…" list.
2. **Per-record delegation.** With ENSv2 Enhanced Access Control, the organization can let a team — or its own AI agent — edit only specific records (e.g. phone numbers) and never the IBAN. The blockchain enforces it.
3. **Public history.** Every change is public and timestamped. A record changed very recently (e.g. IBAN changed less than 24 hours ago) is treated with caution ("cooling-off"): even if the organization's key is stolen, Vero warns.
4. **The Vero agent.** A person pastes or forwards a suspicious message. An LLM understands it (who claims to be the sender, what is being asked). Deterministic code compares every channel in the message with the on-chain records. The LLM explains the verdict in plain language, in the language of the message.
5. **Agents verify agents.** Before an AI agent talks to or pays another agent or organization, it asks Vero (MCP tool) whether that endpoint or IBAN is official. Vero itself is discoverable through its ENS name, `verocheck.eth` on mainnet.

**Why ENS and not a central database?** Each organization publishes and controls its own records; nobody else, Vero included, can change them. Permissions are per record, history is public, and any app or agent can read the records — Vero is just one reader.

**Who decides.** The verdict is computed by plain deterministic code. The LLM only extracts and explains; it can never turn a mismatch into "official". Channels extracted by the LLM are accepted only if they literally appear in the message.

**Fixed rule: the LLM can only add alarm signals.** It never removes a signal found by the code and never makes a verdict more favorable (🔴 stays 🔴, 🟡 never becomes 🟢). Texts for the user are in English. 🟢 says "Official channels", never "Safe", and reminds what the organization never asks for (e.g. "Demo Bank never asks for your PIN or one-time codes").

**Fixed rule: the explanation uses only facts.** The LLM may use only facts from the message and from the ENS records; it never invents channels or details (no "official app", no "number on your card" unless they are in the records). Its only advice: don't reply, call or click, and contact the organization through its official channels, quoted from the records (e.g. "call Demo Bank's official number, +44 20 7946 0123"; phone numbers are formatted in code for display only, records stay unformatted). We know which channels a message uses, not who wrote it: say "this message doesn't use Demo Bank's official channels", never "this message is not from Demo Bank". Code enforces part of it: an explanation containing a channel that is neither in the message nor in the records is dropped. Forbidden requests are shown in plain words ("your seed phrase", not "seed-phrase").

**Invisible blockchain.** The user never touches a wallet or sees a hash: they paste a message and get 🟢 / 🔴 / 🟡 with a short explanation.

**Who is the real Demo Bank?** Vero keeps the list of verified organizations on-chain, in a text record of `vero.eth` (`verified-orgs`). In production an organization's ENS name would be its own web domain (ENS supports DNS names), which people already know.

All organizations in the demo are fictional: Demo Bank (`demobank.eth`, bank), Demo Post (`demopost.eth`, courier), Demo Exchange (`demoexchange.eth`, crypto exchange). They use `.example` domains and UK phone numbers reserved for fiction (020 7946 0xxx, 0113 496 0xxx, 0161 496 0xxx, 07700 900xxx). Never publish records claiming to be a real organization: that would itself be impersonation.

## 3. The hackathon

- ETHGlobal **Agentic Markets**, async, Dec 3–10 2026. Solo.
- **Submission deadline: Sunday Dec 6, 12:00 EST = 18:00 Rome.** Aim to submit by 17:00.
- Required: public GitHub repo, project description, **demo video of 2–4 minutes** (at least 720p, recorded on a computer not a phone, no AI voiceover, not sped up).
- **Frequent commits** — a few huge commits can lead to disqualification. Work must be done during the hackathon.
- **AI usage must be documented** in `AI_USAGE.md`; spec files like this one are part of it.
- Judging criteria: Technicality, Originality, Practicality, Usability, WOW factor.
- Round 1 is async; the top 10 teams go to a live finalist round (Mon Dec 7, 18:00 Rome): 4 min demo + 3 min Q&A.
- A project can apply to up to 3 partner prizes.

## 4. Target prize: ENS — "Best Integration of AI Agents with ENSv2"

$5,000 total: 1st $2,000, 2nd $1,500, 3rd $1,000, 4th $500.

What ENS asks for (summary of the prize page): a functional project where ENSv2 gives agents a name others can find, verify and pay. Ideas they list: agent fleets as subnames; Enhanced Access Control to delegate the right to edit specific records to an agent; publishing what an agent does and how to reach it over MCP or A2A (ENSIP-26); linking the name to an on-chain agent registry (ENSIP-25 / ERC-8004); name-owned accounts (ENSIP-28); payment preferences (ENSIP-31).

**Qualification requirements — all must be met:**
- It must be obvious how ENS improves the agent's identity or discoverability, not a cosmetic add-on.
- The agents' names must be registered on Sepolia or Mainnet and resolve (bonus for Mainnet; ENSv2 is live on mainnet since Oct 27, 2026: Vero's agent name `verocheck.eth` goes on mainnet, the fictional organizations stay on Sepolia).
- The demo must be functional, with **no hard-coded values**: everything is read live from ENS.
- **A link to a working live demo is required — a video alone won't qualify.** The app must be deployed online.

How Vero meets them:
- `verocheck.eth` (mainnet) is the agent's identity: ENSIP-26 records say what it does and where to reach it (MCP endpoint, web page). Any agent can discover Vero by name.
- Organizations publish their official agents' endpoints in their ENS names, and Vero lets other agents verify them (against agent impersonation: tool spoofing, fake agent cards).
- Enhanced Access Control: the organization delegates to its own agent the right to edit only some records.
- Optional: ENSIP-25 link to an ERC-8004 registry entry.

Links: [ENSIP-25](https://docs.ens.domains/ensip/25) · [ENSIP-26](https://docs.ens.domains/ensip/26) · [ENSIP-28](https://docs.ens.domains/ensip/28) · [ENSIP-31](https://docs.ens.domains/ensip/31) · [ENSv2 docs](https://docs.ens.domains/ensv2/overview) · [ens-cli](https://github.com/ensdomains/ens-cli) · [Building with AI](https://docs.ens.domains/building-with-ai/)

## 5. Technical choices (fixed)

- JavaScript (ES modules) on Node.js 22+ (Giacomo has v26; Vercel supports 22, 24, 26). No TypeScript, no build step, no frontend framework: plain HTML/CSS/JS for the page.
- viem for everything on-chain. Other dependencies only when a brick needs them (LLM SDK, MCP SDK, Telegram…).
- Tests with Node's built-in runner (`node --test`).
- Chains: the demo organizations and `verified-orgs` (on `vero.eth`) stay on Sepolia, because they are fictional; the server reads them there. Only Vero's agent name, `verocheck.eth`, goes on mainnet (12 months, ENSIP-26 records), so agents can find Vero. Two separate settings in `src/network.js`: organizations default Sepolia, Vero's agent name default mainnet.
- Secrets never in the repo: private keys in `wallets.json` (local, gitignored), API keys in `.env` (gitignored) or in the hosting's environment variables. The deployed server only reads from ENS and never needs a private key.
- UI in English; the agent answers in the language of the message.
- Giacomo is on Windows (PowerShell in VS Code). If `npm` is blocked by the execution policy, use `npm.cmd`.

### Planned structure (grows brick by brick — don't create files before they're needed)

```
src/ens.js       read records from ENS
src/history.js   records and resolver history (events, cached) and the 24-hour base for cooling-off
src/extract.js   find phones, links/domains, emails, IBANs, SMS senders in a text
src/verify.js    deterministic comparison → verdict
src/llm.js       LLM: understand the message, explain the verdict
src/erc8004.js   ERC-8004 registration file and ENSIP-25 keys (pure functions)
src/identity.js  ERC-8004 identity checked both ways (ENS <-> registry, same owner)
src/check.js     check a message end to end (ENS + extract + verify + LLM); used by CLI and server
src/api.js       HTTP handlers (standard Request -> Response) + what the page shows
src/limits.js    anti-abuse limits, all in one place (overridable with environment variables)
src/store.js     counters and cache: Upstash Redis online, memory locally
cli.js           terminal entry point
scripts/         setup scripts that send transactions (run locally); demo organizations in scripts/orgs.json,
                 created by scripts/setup-orgs.js (plans and checks balances first; --dry-run sends nothing)
api/             Vercel functions (thin wrappers around src/api.js)
server.js        local server: same handlers + the page (node server.js)
owner/           owner page, local only (never deployed): ERC-8004 registration + ENSIP-25 link, signed with Rabby
public/          web page (plain HTML/CSS/JS)
test/            tests
```

### Records schema (proposal — finalize in brick 2)

On the organization's name (e.g. `demobank.eth`), one text record per channel, comma-separated values:

| Key | Example |
|---|---|
| `display` | Demo Bank |
| `domains` | demobank.example (official web **and** email domains; subdomains allowed; `.example` is reserved, so it can't belong to a real company) |
| `phone` | +442079460123 (UK range reserved for fiction) |
| `sms` | DemoBank |
| `iban` | GB62DEMO00000012345678 |
| `deposit-address` | official crypto deposit address (Demo Exchange: its own wallet address) |
| `never-asks` | password, pin, otp, remote-access, crypto (also: seed-phrase, private-key, card-details, payment) |
| `com.twitter`, `org.telegram` | official handles |
| `agent-context`, `agent-endpoint[mcp]` | the organization's official AI agent (ENSIP-26) |

On Vero's agent name (`verocheck.eth` on mainnet; `vero.eth` while the identity network is Sepolia): `description`, `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[web]`. On `vero.eth` (Sepolia, next to the fictional organizations): `description` (already set), `verified-orgs` (comma-separated ENS names).

Use standard keys where they exist (ENSIP-5 global keys, ENSIP-26 for agents). One key per channel matters because Enhanced Access Control permissions are per key.

### Verdict rules (deterministic, `src/verify.js`)

- 🔴 **Not official**: any channel in the message (domain, email, phone, IBAN, crypto address, SMS sender, agent endpoint) is not in the organization's records, or the message asks for something in `never-asks`.
- 🟡 **Caution**: the organization is not in `verified-orgs`; or no checkable channel was found; or a channel is new (cooling-off, below); or the history can't be read ("Vero couldn't read the history of these records right now", never 🟢); or no organization can be identified and the channels belong to none of them: "Not an official channel of any organization Vero can check", which is not proof of a scam.
- **Cooling-off: one rule, 24 hours, no exceptions** (`COOLING_OFF_HOURS` in `src/verify.js`, the only place; `src/history.js` reads, `src/verify.js` decides). Base = per key, the last value written before 24 hours ago; nothing written before then = empty base. No exception for first writes, new keys or new names: a first write can't be told apart from an attacker's (new key, old logs lost, new resolver).
  - A channel is new if it is official with the current records but not with the base (same `isOfficial`, so subdomains, phones, agent endpoints work as always): 🟡 "The IBAN … was added to Demo Bank's records 12 minutes ago. New official channels are treated with caution for 24 hours." 🔴 always wins.
  - `verified-orgs`: an organization not in the list 24 hours ago is not verified yet (🟡, with reason).
  - `never-asks` = union of base and current (removing "otp" with a stolen key doesn't help).
  - `display`: an organization recognized by a display name that wasn't there 24 hours ago → 🟡 (recognized by its SMS sender instead: the sender is a channel and is checked as one).
  - Resolver: set (registration or change, `ResolverUpdated` from the .eth registry) less than 24 hours ago → 🟡, and nothing shown as official (a resolver can be prepared in advance with a history of its own). Same for `vero.eth`: nobody verified.
  - Completeness: for every key used (channels, `never-asks`, `display`, `verified-orgs`) the last value in the logs must be the live value, and the last resolver change the live resolver; otherwise 🟡 "Vero couldn't read the history of these records right now". Logs only from `logsRpc`, never from an RPC that silently drops old logs. With old logs lost the base is just emptier: at worst 🟡, never 🟢. Online, the newest blocks are cached up to 60 s, so right after a change the page can say "couldn't read the history" for up to a minute.
  - New values are never shown as official: not in `officialChannels` (page, MCP), not in the LLM's contacts, not in the reminder. Records that aren't channels (`notice`, `description`, `agent-context`…) don't count.
- **Known limits** (to say in Q&A):
  1. A resolver prepared in advance with a fake history: covered, because the switch to it (`ResolverUpdated`) waits 24 hours like any other change. Only `<label>.eth` names are supported (the registry's events); any other name → 🟡 "couldn't read the history".
  2. A name that expires and is re-registered by someone else: in production `verified-orgs` should bind the owner too, not just the name.
  3. Vero's own key stolen: an organization added to `verified-orgs` passes after 24 hours.
  4. A legitimate change waits 24 hours too: an organization publishes a new channel a day before using it.
- **Which organization.** First the one the message claims to be (its name or SMS sender). If none, reverse lookup: the verified organization owning most of the message's channels ("Identified by its channels as …"). A bare channel (a number, an IBAN, a link, an email, a 0x address) works the same way.
- 🟢 **Official**: at least one channel found, all of them match, nothing forbidden is asked, records are stable.
- Domains are compared on the registrable domain: `login.demobank.example` ✅, `demobank-secure.example` ❌, `dernobank.example` ❌ (typosquatting: "rn" looks like "m"). Phones are normalized; IBANs have spaces removed and are uppercased; crypto addresses (`0x` + 40 hex) are compared case-insensitively with `deposit-address`.

## 6. ENSv2 on Sepolia — what we already know works

Feasibility was tested end-to-end on Dec 3. The test scripts are in `C:\Users\giaco\Desktop\prova-ens\`, outside this repo: `prova.mjs` (registration, own resolver, text records, per-key delegation, events), `registra-nome.mjs`, `verifica-nome.mjs`. Reuse their logic, rewritten cleanly into this repo.

Contract addresses (pinned in ens-cli; they match the docs — the ENSv2 repo head lists different ones, don't use those):

| Contract | Address |
|---|---|
| ETH registrar | `0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3` |
| MockUSDC (payment token, free mint) | `0x240b0316Df57887DBBE58b586508b19e633a14aa` |
| Resolver factory (VerifiableFactory) | `0xDa70306C98E97eCe36F997a21368e53298572991` |
| PermissionedResolver implementation | `0x115eb53F0c60696633855F90b138178Fb40b2b2C` |
| Universal Resolver | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |

RPC: `https://ethereum-sepolia-rpc.publicnode.com` (override with `SEPOLIA_RPC`). Event logs (history) from `https://sepolia.gateway.tenderly.co` (override with `SEPOLIA_LOGS_RPC`), never publicnode: its backends drop logs older than ~1.5 days at random ("pruned history unavailable"). Resolver changes: `ResolverUpdated(tokenId, resolver, sender)` from the .eth registry (`ethRegistry` in `src/network.js`: Sepolia `0xd4eb…8b4`, mainnet `0xf60a…5e2`, both seen on-chain), tokenId = labelhash with its last 4 bytes zeroed.

**Networks**: `src/network.js` is the one place with chain, RPC, explorer, ENSv2 addresses and Vero's agent name per network. Two settings, each `sepolia` or `mainnet`: `VERO_ORGS_NETWORK` (organizations and `verified-orgs`, default `sepolia`) and `VERO_IDENTITY_NETWORK` (Vero's agent name, default `mainnet`: `verocheck.eth` on mainnet, `vero.eth` on Sepolia). Mainnet RPC `https://ethereum-rpc.publicnode.com` (override with `MAINNET_RPC`). Setup scripts refuse to run on mainnet (wallets.json is testnet only); the one exception is `scripts/register-identity.js`, which registered `verocheck.eth` (key in `wallets.mainnet.json`, gitignored, no powers or funds left).

**Nonce with public nodes**: right after a confirmation, a public node (publicnode) can be a block behind and return an old nonce: "Nonce provided for the transaction is lower than the current nonce" (seen twice while registering `verocheck.eth`). `scripts/register-identity.js` reads the nonce once (`blockTag: 'pending'`) and increments it for each transaction; `scripts/lib.js` still lets viem read it each time.

Mainnet ENSv2 (checked Dec 4, read-only): same in the [ENS docs deployments page](https://docs.ens.domains/learn/deployments/), [ens-cli `src/lib/contracts.ts`](https://github.com/ensdomains/ens-cli/blob/main/src/lib/contracts.ts) and [ensjs `chain.ts`](https://github.com/ensdomains/ensjs/pull/407); all have code on mainnet.

| Contract | Address |
|---|---|
| ETH registrar | `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81` (MIN_COMMITMENT_AGE 60 s) |
| Payment token: USDC (real) | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (registrar prices in it) |
| Resolver factory (VerifiableFactory) | `0x77510ba162dfeA3d8989E3f0928a691B345730D2` |
| PermissionedResolver implementation | `0x565b0F456a04Ac9b48758190e90030623Cff57C5` |
| Universal Resolver | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` (same as viem's default) |

ERC-8004 IdentityRegistry (`agentRegistry` in `src/network.js`; source: README of [erc-8004-contracts](https://github.com/erc-8004/erc-8004-contracts), the mainnet one is also in ENSIP-25's example):

| Network | IdentityRegistry |
|---|---|
| Mainnet | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` |
| Sepolia | `0x8004A818BFB912233c491871b3d84c89A494BD9e` |

ENSIP-25 key on the ENS name: `agent-registration[<registry as ERC-7930, lowercase hex>][<agentId>]`, any non-empty value (recommended `"1"`); missing or empty = not linked. ERC-7930 for EVM: `0x` + `0001` + `0000` + chain id length (1 byte) + chain id (big-endian, no leading zeros) + `14` + address. Mainnet registry → `0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432`. `agent-context` cites the key (ENSIP-26), so the agentId is found from the name.

Mainnet names (Dec 4): `vero.eth` and `demobank.eth` are taken by others. `verocheck.eth` is free: 8.000021 USDC for 365 days (`getRegisterPrice` base 8000021, premium 0).

Our names:

| Name | Owner | Resolver |
|---|---|---|
| `vero.eth` (Sepolia) | `0x05A6307b18F167f8074Af19702E692AF3701CB91` | `0xd186E6E71988457C2E2847CE1fA5d16468A4E0a3` |
| `verocheck.eth` (mainnet) | `0x9Af0E8f0017100524a7B25AB2966259e0698e24a` (Giacomo's Rabby wallet) | `0xe38965a2B0bAf653A1e0fC0AeaC461E24731b8DF` (all roles to the owner only) |

How things work (all verified on Sepolia):
- **Read**: `publicClient.getEnsText({ name: normalize(name), key })` works through the Universal Resolver.
- **Register** (commit/reveal): `makeCommitment` → `commit` → wait `MIN_COMMITMENT_AGE` (60 s) plus a margin → `register(label, owner, secret, subregistry = 0x0, resolver, duration, MockUSDC, referrer = 0x0)`. Price in MockUSDC (6 decimals): 4-letter names 160/year, 5+ letters 8/year. Get MockUSDC with `mint(to, amount)`, then `approve` the registrar.
- **Own resolver per owner**: deployed with the factory's `deployProxy(impl, salt, initData)`, where `salt = keccak256(abi.encode(keccak256("OwnedResolver"), owner, index))`. The address is predictable with CREATE2 (see `prova.mjs`). Init: `initialize([{ account: owner, roleBitmap: all roles }], [])`.
- **Write**: `setText(dnsEncodedName, key, value)` on the resolver (name DNS-encoded with `packetToBytes`).
- **Per-key delegation (EAC)**: `grantSetterRoles(encodeFunctionData(setText, ['0x', key, '']), account)` lets that account set only that key; other keys revert with `EACUnauthorizedAccountRoles`. The grant applies to every name served by that resolver instance, so each organization needs its own resolver (its own owner, or another salt index).
- **History**: the resolver emits `TextUpdated(recordId, keyHash, key, value)`; block timestamps say when each record changed. One resolver can serve several names (the one of `vero.eth` also serves the Dec 3 test name): the deployed resolver links a name to its `recordId` with an event whose name isn't in the published source, selector `0x66fd1d4e…` (topics: recordId, namehash; data: DNS-encoded name). Logs are read from `historyFromBlock` (per network in `src/network.js`) in 10,000-block ranges.
- ens-cli (experimental) can manage subregistries and subnames; we don't need subnames for now.

## Status (Dec 5)

- Done: bricks 1–7 (incl. 5b, 5c), 8 (8a MCP tool `verify_counterparty` at `/api/mcp`; 8b official agent endpoints as channels; 8c ENSIP-26 records written on `vero.eth`, `/api/agent`, `examples/payment-agent.js`) and 9 (`demobank-agent` may set only `notice`, granted on Sepolia; `scripts/agent-notice.js`). Brick 10 done (cooling-off, `node cli.js <name> --history`, `scripts/attack-iban.js`): tried on Sepolia (attack and restore on Dec 5) and online. Live demo: https://vero-lilac.vercel.app (Vercel + Upstash Redis, auto-deploy from `main`; `/api/health` shows store and LLM status, never secrets). If Redis fails or its free quota runs out, memory counters take over. Local server listens on 127.0.0.1 (`HOST` to change).
- Note when the AI explanation is missing, by cause: minute limit ("try again in a minute"), daily limit per IP or global ("paused for today"), error or no AI ("not available right now"); always "The verdict isn't affected: it comes from the official records."
- Page rules: minimal black and white, the only colors are the verdicts'; Geist; one text size (16px) and one line height for everything except the "vero" wordmark and the bottom line "Demo organizations on Sepolia testnet (fictional) · Vero's agent on Ethereum mainnet: <name from /api/agent, hidden if it doesn't answer> · GitHub" (13px, #525252); hierarchy only through weight (600/700) and color (#0A0A0A, #525252, verdict colors). Text from the server is inserted as text, never HTML.
- LLM rules: see §2 (only adds alarms; explanation uses only facts from the message and the records; "doesn't use X's official channels", never "not from X").
- Mainnet: ENSv2 is live on mainnet since Oct 27, 2026. Decision (Dec 4): only Vero's agent name goes on mainnet; organizations and `verified-orgs` stay on Sepolia. ✅ Done Dec 5: `verocheck.eth` registered for 12 months, owned by Giacomo's Rabby wallet, its own resolver, 4 records (`description`, `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[web]`), with `scripts/register-identity.js` (rehearsed on Sepolia first). The script's key paid and wrote the records, then revoked all its roles and sent the leftover ETH and USDC back: it has no powers left. We didn't use the ENS app because it asks to sign a "Smart Sessions" permission with a SUDO policy that never expires. The identity network now defaults to mainnet: page, `/api/agent` and `examples/payment-agent.js` find Vero there.
- Brick 11a done (Dec 5, code only, no transactions): `src/erc8004.js` (ERC-7930, ENSIP-25 keys, registration file) and `GET /.well-known/agent-registration.json` (rewrite in `vercel.json` to `/api/registration`; same route in `server.js`), built live from `verocheck.eth`'s records; `registrations` is `[]` until the ENSIP-25 record is set.
- Brick 11b done (Dec 5, signed with Rabby): Vero is **agent 56853** in the mainnet ERC-8004 IdentityRegistry (tx `0xc656d8a4c1d03afc47e6f28b4f94d9232694d48644828282dbede49ecf44bcd7`, block 26565752), tokenURI = https://vero-lilac.vercel.app/.well-known/agent-registration.json. On `verocheck.eth`, one multicall (tx `0xf796a459198fdc11f01e26f44398a83df5aefd3b69355895a93d43c24aa715ba`, block 26565769): `agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][56853]` = "1", and `agent-context` cites that key. The registration file lists agent 56853. Owner page `owner/`, local only (served by `server.js` to 127.0.0.1 only, excluded from Vercel by `.vercelignore`). The local server reads, simulates and prepares; Rabby signs (EIP-6963, rdns `io.rabby`). Tx 1 `register(agentURI)` on the ERC-8004 registry, proposed only if `balanceOf` (rpc) and `Registered` events (logsRpc, from block 26560241 = Dec 5) both show no agent; tx 2 one `multicall` on the resolver: ENSIP-25 record = "1" and `agent-context` citing the key (unchanged if already cited; two `setText` if multicall fails in simulation). Pending hashes and the confirmed agentId are kept in localStorage.
  - Use: `node server.js`, open http://127.0.0.1:3000/owner in the browser with Rabby. The plan shows without connecting; buttons enable only for the owner of `verocheck.eth` on mainnet, after a passing simulation; one click = one transaction.
- Brick 11c done (Dec 5, no transactions): `src/identity.js` checks an agent's ERC-8004 identity both ways, read live, never throws: ENS -> registry (agentId cited in `agent-context`, ENSIP-25 record non-empty), registry -> ENS (tokenURI file: https, 5 s, 64 KB, no redirects; registration-v1, ENS service = the name, MCP = `agent-endpoint[mcp]`, agentId listed), same owner (`ownerOf` = `findOwner`). `/api/agent` adds `erc8004` (null if no registration is cited). `examples/payment-agent.js` prints the check and stops if it fails (skipped with `--endpoint`); `--from-registry <agentId>` starts from the registry (tokenURI -> file -> ENS name -> ENSIP-25 record -> MCP endpoint from the ENS record). Owner check only for `<label>.eth` names.
- Done Dec 5 evening: contacts card (typing only an organization's name shows its official contacts; site only, never in the MCP tool or CLI); lookalike names (`findLookalikeOrg` in `src/verify.js`: "DernoBank", `dem0post.example` → 🔴/🟡 "looks like Demo Bank's name but isn't it"); final README (with "Try it" examples, each checked with `node cli.js "<text>" --no-ai`), `AI_USAGE.md` log, `LICENSE` (MIT).
- Done Dec 6 morning (5 fixes, before the video):
  - The LLM gets `has_unofficial_channel` (computed by code, in `explainFacts`): true → "doesn't use X's official channels"; false → it starts from what the message asks for. Never a sentence about "the verdict"; `never_asks` is quoted only as it is, never linked to other requests.
  - `findOrg`: the SMS sender (`From:`) first, otherwise the organization whose display name comes first in the text.
  - `findAsks`: parts split at . ! ? : ; new lines and before but/however/ma/però. A part is not a request only if a negation governs a verb of asking or giving (at most 3 words in between, no comma; "don't forget/hesitate" is not a negation). "No fees", "nothing to pay", "free of charge" are not payment requests. `otp` counts only with a verb that hands the code over (read, tell, give, send, share, reply…) in a part that isn't negated: "your code is 482913, never share it" is not a request.
  - `verify`: a message asking for password, PIN, OTP, card details, seed phrase, private key or remote access that the organization doesn't list in `never-asks` → at least 🟡 ("This message asks for … Before you give it, contact X through its official channels."). Payment and crypto excluded.
  - `GET /api/orgs` (`verifiedOrganizations` in `src/check.js`): `[{ name, display }]`, only organizations in `verified-orgs` for more than 24 hours, sorted by display, `cache-control: public, max-age=60`, 503 if ENS or the history can't be read (never a partial list). The page shows them in a third footer section, "Organizations Vero can check" (selecting one checks its name → contacts card), hidden if `/api/orgs` doesn't answer. Nothing about it in the result card: it would look like part of the verdict.
- Next (Sunday Dec 6): video, submit.

## 7. The plan — bricks in order

Each brick is small, runnable, part of the final product, and gets 1 or 2 commits.

**Friday Dec 4 — the core, in the terminal (MVP without AI)**
0. Add this `CLAUDE.md`; add Claude Code to `AI_USAGE.md`.
1. `package.json` + `src/ens.js` + `cli.js`: `node cli.js vero.eth` prints its records.
2. Create the demo organizations: `scripts/setup-orgs.js` reads `scripts/orgs.json`, gives each organization its own wallet, resolver and name, writes its official channels, and lists them all in `verified-orgs` on `vero.eth`. Check with `node cli.js demobank.eth`.
3. `src/extract.js`: find the channels in a message, with tests.
4. `src/verify.js`: compare with the records → 🟢 / 🔴 / 🟡 with reasons, with tests on real and fake messages. `node cli.js "message text"` prints the verdict.

**Saturday Dec 5 — the agent and the ENSv2 features**

5. LLM (Claude Haiku 5.5, Anthropic API, key `ANTHROPIC_API_KEY` in `.env`): who claims to be the sender, what is being asked (a code, a payment, a click), plain-language explanation. Everything provider-specific stays in `src/llm.js`, which also caps input and output length.
5b. All demo organizations from `scripts/orgs.json` (Demo Bank, Demo Post, Demo Exchange); crypto deposit addresses as a channel.
5c. Reverse lookup of channels across all verified organizations; the explanation uses only facts from the message and the records.
6. Web page: paste a message, see the verdict. Anti-abuse limits, all configurable in one place: rate limit per IP (5 per minute, 100 per day), global cap of 500 LLM calls per day, cache for identical messages, and fallback to the deterministic verdict when the LLM is unavailable or a limit is reached.
7. ✅ Done Dec 4: https://vero-lilac.vercel.app. Deploy online (the live demo link is required) on Vercel (Hobby), with Upstash Redis for counters and cache. Auto-deploy from GitHub on every push. Set `ANTHROPIC_API_KEY`, the Upstash variables and (optionally) the anti-abuse limits through Vercel's environment variables, and check they work online.
8. Agent identity, in three parts:
   - 8a. MCP tool `verify_counterparty` on the server (`/api/mcp`): deterministic verdict only, no LLM.
   - 8b. The organization's official AI agent as a channel: an agent endpoint in the message must match `agent-endpoint[...]` exactly.
   - 8c. ENSIP-26 records on Vero's agent name pointing to the MCP endpoint (`verocheck.eth` on mainnet), a demo agent script that finds Vero by name and calls the tool, and the page's text taken from the configuration.
9. Enhanced Access Control: Demo Bank's agent wallet can write only the `notice` record (ENSIP-5 key), not `phone` or `iban`. Show it working (a real transaction on `notice`) and failing: the IBAN attempt is shown as a simulation (no gas), reverting with `EACUnauthorizedAccountRoles`.
10. History + cooling-off (one 24-hour rule, see §5): `node cli.js <name> --history` shows when each record and the resolver changed; a value added less than 24 hours ago gives 🟡. `notice` never triggers cooling-off: it is not a channel. `scripts/attack-iban.js` simulates a stolen key adding a fake IBAN (`--restore`, `--dry-run`).

**Sunday Dec 6 — finish and submit (deadline 18:00 Rome)**

11. Only if there's time: ENSIP-25 + ERC-8004 registration of the Vero agent; Telegram bot; ENSIP-31.
12. Nicer design, short final README, `AI_USAGE.md` updated.
13. Code freeze around 14:00, then the video, then submit by 17:00.

Priorities: bricks 1–7 are the minimum to submit. 8–10 make us competitive for the ENS prize. 11+ only with spare time. If we're late, cut from the bottom.

## 8. Demo story (video, 2–4 minutes)

1. Fake SMS: "Demo Bank: suspicious login on your account. Call us now on 020 7946 0999 and read us the one-time code we sent you." → 🔴 the number isn't official, and Demo Bank never asks for an OTP.
2. Real message from an official channel → 🟢.
3. Attack: Demo Bank's IBAN was changed 10 minutes ago → 🟡 cooling-off. Run `node scripts/attack-iban.js` shortly before recording and `node scripts/attack-iban.js --restore` right after.
4. Agent to agent: a payment agent finds Vero through `verocheck.eth` and asks whether "Demo Bank's agent" endpoint or IBAN is official → it refuses the fake one.
5. Enhanced Access Control: the bank's agent can update the `notice` record, but its IBAN change is rejected by the resolver (shown as a simulation, no gas: `EACUnauthorizedAccountRoles`).

Timing (24-hour cooling-off, decided Dec 5):
- The video uses **only Demo Bank**. Demo Post and Demo Exchange are 🟡 until Dec 5, 16:21 Rome (added to `verified-orgs` and given their resolvers and records on Dec 4 around 15:15–15:21 UTC).
- Demo Bank's agent endpoint `agent-endpoint[mcp]` (written Dec 5, 10:58 UTC, see `node cli.js demobank.eth --history`) is 🟡 until **Dec 6, 11:58 Rome**: record scene 4 after that.
- The attack (scene 3): `node scripts/attack-iban.js` shortly before recording, `node scripts/attack-iban.js --restore` right after (within 24 hours, or the fake IBAN would count as official).

## 9. Safety rules

- Never read, print, log or commit private keys (`wallets.json`) or `.env`. Check `git status` before suggesting a commit.
- Testnet only. These keys must never hold real funds.
- For scripts that send transactions: explain what they will do, and let Giacomo run them.
- Fictional organizations only.
- Don't run `npm audit fix --force`.
- At the end of each day, add a line to the Log in `AI_USAGE.md`.
