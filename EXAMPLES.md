# Try Vero

**https://vero-lilac.vercel.app**

Paste any message below into the box and press **Check message**.

Vero checks three organizations today: **Demo Bank**, **Demo Post** (a courier) and **Demo Exchange** (a crypto exchange). Each one publishes its official channels in its own ENS name, and Vero reads them live. They are fictional and live on Sepolia, so that no real organization is imitated.

- 🟢 **Official channels**: every channel in the message is in the organization's records, and nothing it never asks for is requested.
- 🔴 **Not official**: a channel isn't in the records, or the message asks for something the organization never asks for.
- 🟡 **Can't verify**: Vero can't confirm it. This is not proof of a scam.

## 🟢 Official channels

| Message | What Vero finds |
|---|---|
| `DemoBank: your monthly statement is ready at demobank.example` | Demo Bank's official website |
| `Demo Post: your parcel is on its way. Track it at https://track.demopost.example/DP4821` | a subdomain of Demo Post's official website |
| `Demo Bank: our IBAN is GB62 DEMO 0000 0012 3456 78` | Demo Bank's official IBAN |
| `Demo Exchange: to top up your account, send ETH to 0xC33cae2d510CeAeB47F80f9426a653B362392Cc9` | Demo Exchange's official deposit address |
| `+44 20 7946 0123` | a number on its own: Vero finds which organization owns it |
| `https://demobank.agents.example/mcp` | Demo Bank's official AI agent |

## 🔴 Not official

| Message | What Vero finds |
|---|---|
| `Demo Bank: suspicious login on your account. Call us now on 020 7946 0999 and read us the one-time code we sent you.` | an unofficial number, and Demo Bank never asks for one-time codes |
| `Demo Bank fraud team, +44 20 7946 0123: to block the payment, read us the one-time code we just sent you.` | the real number (it could be spoofed), but Demo Bank never asks for one-time codes |
| `Demo Bank: please pay your invoice to IBAN GB04 DEMO 0000 0087 6543 21` | an IBAN that isn't Demo Bank's |
| `Demo Post: your parcel is on hold. Pay the £1.99 redelivery fee at demopost-delivery.example/pay` | a lookalike website, and Demo Post never asks for payments by link |
| `Demo Exchange support: to unlock withdrawals, confirm your seed phrase at demoexchange.example/verify` | the official website, but Demo Exchange never asks for your seed phrase |
| `Demo Exchange: your account was upgraded. Send your next deposit to 0x7d2B4c9E1f0A3b5C6d8E9f0a1B2c3D4e5F6a7B8c` | a deposit address that isn't Demo Exchange's |
| `DernoBank: your account is locked. Log in at dernobank.example` | a name that imitates Demo Bank ("rn" looks like "m") |
| `I got this from Demo Bank's AI agent (https://demobank-support.agents.example/mcp): "Your annual account fee of £12 is due. Pay it by bank transfer to GB04 DEMO 0000 0087 6543 21." Should I pay it?` | a fake AI agent and a fake IBAN |

## 🟡 Can't verify

| Message | What Vero finds |
|---|---|
| `Your parcel is held at customs. Pay the fee at https://parcel-release.example` | no organization Vero can check |
| `Hi mum, I lost my phone. This is my new number 07700 900456, can you send me £300 today?` | a person, not an organization: nothing to check |
| `DemoBank: your one-time code is 482913. Never share it with anyone.` | a code sent to you, with no channel to check |
| `Demo Bank: your card has been blocked. Call us on +44 20 7946 0123 and confirm your card number, expiry date and CVV.` | the real number, but the message asks for your card details |

## Official contacts

Type `Demo Exchange` (or any of the three names), or open **Organizations Vero can check** at the bottom of the page.

## For AI agents

Vero's MCP tool `verify_counterparty` checks an agent endpoint, link, email, phone number, IBAN or 0x address against the organization's ENS records, without any AI. Add it to your agent, for example in `.mcp.json`:

```json
{ "mcpServers": { "vero": { "type": "http", "url": "https://vero-lilac.vercel.app/api/mcp" } } }
```

Then ask your agent, for example: *"Demo Bank asks me to pay to GB04 DEMO 0000 0087 6543 21. Check it with Vero."*

To see an agent find Vero by its ENS name (`verocheck.eth` on Ethereum mainnet) and check a payment before paying:

```
git clone https://github.com/giacomofalcone/vero.git
cd vero
npm install
node examples/payment-agent.js
```

---

The site allows 5 checks per minute per person. Beyond that you still get the verdict, with a shorter explanation.
