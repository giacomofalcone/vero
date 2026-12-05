// Owner page (local only). The wallet is used only to connect, to switch network and to send a
// transaction after a click; every read, simulation and transaction comes from the local server
// (/owner/api/…). Text from the server is always inserted as text (never as HTML).

const RABBY = 'io.rabby'
const STORE = 'vero-owner:' // localStorage: pending transactions and the confirmed agentId

const walletBox = document.getElementById('wallet')
const stepsBox = document.getElementById('steps')

let wallet = null // { provider, name, rdns, isRabby, others }
let account = null
let chainId = null
let plan = null
let planError = null
let busy = false
const messages = { register: [], link: [] } // [{ tone, text, href? }]

// --- Small helpers ---
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'onclick') node.addEventListener('click', value)
    else if (key === 'disabled') node.disabled = Boolean(value)
    else node.setAttribute(key, value)
  }
  for (const child of children) if (child != null && child !== false) node.append(child)
  return node
}
const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text)
const mono = (text) => el('span', { class: 'mono' }, text)
const mark = (ok) => el('span', { class: ok ? 'ok' : 'bad' }, ok ? '✅ ' : '❌ ')
const same = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase()
const addressLink = (address) => link(`${plan.network.explorer}/address/${address}`, address)
const txLink = (hash) => link(`${plan.network.explorer}/tx/${hash}`, hash)

// Pending transactions and the agentId hint, per network: { network, value }.
const stored = (what) => {
  try {
    return JSON.parse(localStorage.getItem(STORE + what))
  } catch {
    return null
  }
}
const saved = (what) => {
  const v = stored(what)
  return v && plan && v.network === plan.network.name ? v.value : null
}
const save = (what, value) => localStorage.setItem(STORE + what, JSON.stringify({ network: plan.network.name, value }))
const forget = (what) => localStorage.removeItem(STORE + what)

function rows(pairs) {
  const dl = el('dl', { class: 'channels' })
  for (const [label, value] of pairs) if (value != null) dl.append(el('dt', {}, label), el('dd', {}, value))
  return dl
}

// --- Wallet (EIP-6963: pick Rabby by rdns; fall back to window.ethereum) ---
async function discoverWallets() {
  const found = []
  const onAnnounce = (event) => {
    const detail = event.detail
    if (detail?.provider && detail?.info && !found.some((f) => f.info.uuid === detail.info.uuid)) found.push(detail)
  }
  window.addEventListener('eip6963:announceProvider', onAnnounce)
  window.dispatchEvent(new Event('eip6963:requestProvider'))
  await new Promise((resolve) => setTimeout(resolve, 600))
  window.removeEventListener('eip6963:announceProvider', onAnnounce)
  const rabby = found.find((f) => f.info.rdns === RABBY)
  const others = found.filter((f) => f !== rabby).map((f) => `${f.info.name} (${f.info.rdns})`)
  if (rabby) return { provider: rabby.provider, name: rabby.info.name, rdns: rabby.info.rdns, isRabby: true, others }
  const legacy = window.ethereum
  if (!legacy) return null
  const name = legacy.isRabby ? 'Rabby' : legacy.isBraveWallet ? 'Brave Wallet' : legacy.isMetaMask ? 'MetaMask or compatible' : 'Unknown wallet'
  return { provider: legacy, name: `${name} (window.ethereum)`, rdns: null, isRabby: Boolean(legacy.isRabby), others }
}

function walletError(e) {
  if (e?.code === 4001) return 'Rejected in the wallet: nothing was sent.'
  if (e?.code === -32002) return 'The wallet already has a request open: check the wallet.'
  return e?.message || String(e)
}

async function connect() {
  try {
    const accounts = await wallet.provider.request({ method: 'eth_requestAccounts' })
    account = accounts?.[0] || null
    chainId = parseInt(await wallet.provider.request({ method: 'eth_chainId' }), 16)
  } catch (e) {
    alert(walletError(e))
  }
  render()
}

async function switchChain() {
  try {
    await wallet.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + plan.network.chainId.toString(16) }] })
    chainId = parseInt(await wallet.provider.request({ method: 'eth_chainId' }), 16)
  } catch (e) {
    alert(walletError(e))
  }
  render()
}

// Ready to send: owner connected, right network, both read again from the wallet now.
async function checkWallet(p) {
  const accounts = await wallet.provider.request({ method: 'eth_accounts' })
  const current = parseInt(await wallet.provider.request({ method: 'eth_chainId' }), 16)
  if (!same(accounts?.[0], p.owner)) throw new Error(`The connected account is not the owner of ${p.name} (${p.owner}).`)
  if (current !== p.network.chainId) throw new Error(`The wallet is not on ${p.network.label} (chain ${p.network.chainId}).`)
  account = accounts[0]
  chainId = current
}

const ownerReady = () => Boolean(plan && wallet && account && same(account, plan.owner) && chainId === plan.network.chainId)

// --- Server ---
async function fetchPlan() {
  // The agentId from a confirmed receipt, also on the first load: the server uses it only on its
  // own network, so a node a block behind can't make it propose a second registration.
  const hint = stored('agentId')
  const query = hint ? `?${new URLSearchParams({ agentId: hint.value, network: hint.network })}` : ''
  const res = await fetch(`/owner/api/plan${query}`)
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

async function refresh() {
  try {
    plan = await fetchPlan()
    planError = null
  } catch (e) {
    planError = e.message
  }
  render()
}

// The transaction a step would send now, and why it can't (null = it can).
const stepTx = (p, step) => (step === 'register' ? (p.register.done ? null : p.register.tx) : p.link?.txs?.[0] || null)
function stepBlocked(p, step) {
  const s = step === 'register' ? p.register : p.link
  if (!s) return 'Not ready.'
  if (s.blocked) return s.blocked
  if (!s.simulation?.ok) return 'The simulation did not pass.'
  return null
}

// One click = one transaction. The plan is read again first: the transaction must be the one shown.
async function send(step, shown) {
  if (busy) return
  busy = true
  messages[step] = []
  render()
  try {
    const fresh = await fetchPlan()
    plan = fresh
    const tx = stepTx(fresh, step)
    if (!tx || tx.to !== shown.to || tx.data !== shown.data) throw new Error('The plan changed since it was shown: check it again.')
    const blocked = stepBlocked(fresh, step)
    if (blocked) throw new Error(blocked)
    if (saved(`${step}-tx`)) throw new Error('A transaction for this step is already pending.')
    await checkWallet(fresh)
    const hash = await wallet.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from: account, to: tx.to, data: tx.data, value: '0x0' }],
    })
    save(`${step}-tx`, hash)
    await waitFor(step, hash)
  } catch (e) {
    messages[step].push({ tone: 'bad', text: walletError(e) })
  } finally {
    busy = false
    await refresh()
  }
}

// Wait for a sent transaction (the local server polls the node), then read its result.
async function waitFor(step, hash) {
  messages[step] = [{ tone: 'muted', text: 'Sent, waiting for confirmation: ', hash }]
  render()
  const res = await fetch(`/owner/api/receipt?hash=${hash}`)
  const data = await res.json()
  if (!res.ok) {
    messages[step] = [{ tone: 'warn', text: `${data.error} Transaction: `, hash }] // still pending: kept
    return
  }
  forget(`${step}-tx`)
  if (data.status !== 'success') {
    messages[step] = [{ tone: 'bad', text: 'The transaction failed (reverted): ', hash }]
    return
  }
  messages[step] = [{ tone: 'ok', text: `Confirmed in block ${data.blockNumber}: `, hash }]
  if (step === 'register') {
    if (data.agentId == null) messages[step].push({ tone: 'bad', text: 'No Registered event for the owner in the receipt: check it on Etherscan.' })
    else save('agentId', data.agentId)
  }
}

// After a reload: wait for transactions sent before it.
async function resumePending() {
  for (const step of ['register', 'link']) {
    const hash = saved(`${step}-tx`)
    if (!hash) continue
    busy = true
    try {
      await waitFor(step, hash)
    } catch (e) {
      messages[step].push({ tone: 'bad', text: e.message })
    } finally {
      busy = false
    }
    await refresh()
  }
}

// --- Rendering ---
function renderMessages(step) {
  return messages[step].map((m) => el('p', { class: m.tone }, m.text, m.hash ? txLink(m.hash) : null))
}

function renderWallet() {
  const box = [el('h2', {}, '0. Wallet')]
  if (!wallet) {
    box.push(el('p', { class: 'bad' }, 'No wallet found. Open this page in the browser where Rabby is installed.'))
    return box
  }
  box.push(el('p', {}, mark(wallet.isRabby), `Wallet: ${wallet.name}${wallet.rdns ? ` (${wallet.rdns})` : ''}`))
  if (!wallet.isRabby) box.push(el('p', { class: 'warn' }, 'This is not Rabby. Check which wallet opens before you sign.'))
  if (wallet.others.length) box.push(el('p', { class: 'muted' }, `Other wallets in this browser: ${wallet.others.join(', ')}`))
  if (!account) {
    box.push(el('button', { class: 'secondary', onclick: connect }, 'Connect wallet'))
    return box
  }
  box.push(el('p', {}, 'Account: ', mono(account)))
  if (!plan) return box
  const rightChain = chainId === plan.network.chainId
  box.push(el('p', {}, mark(rightChain), `Network: chain ${chainId}${rightChain ? ` (${plan.network.label})` : `, not ${plan.network.label} (chain ${plan.network.chainId})`}`))
  if (!rightChain) box.push(el('button', { class: 'secondary', onclick: switchChain }, `Switch to ${plan.network.label}`))
  const isOwner = same(account, plan.owner)
  box.push(el('p', {}, mark(isOwner), isOwner
    ? `This account is the owner of ${plan.name}.`
    : `This account is not the owner of ${plan.name} (owner: ${plan.owner}). Stopped: switch account in the wallet.`))
  return box
}

function txBlock(step, tx, { label, contract, buttonText }) {
  const blocked = stepBlocked(plan, step)
  const pending = saved(`${step}-tx`)
  const out = [
    el('p', {}, el('strong', {}, 'Call: '), mono(label)),
    el('p', { class: 'target' }, `To: ${contract} `, addressLink(tx.to), ' — compare it with the wallet popup.'),
  ]
  if (blocked) out.push(el('p', { class: 'warn' }, blocked))
  else if (pending) out.push(el('p', { class: 'warn' }, 'Waiting for the transaction sent before: ', txLink(pending)))
  const ready = ownerReady() && !blocked && !pending && !busy
  out.push(el('button', { class: 'primary', disabled: !ready, onclick: (e) => { e.currentTarget.disabled = true; send(step, tx) } }, buttonText))
  if (!ownerReady()) out.push(el('p', { class: 'muted' }, 'Connect the owner\'s wallet on the right network to enable the button.'))
  if (pending && !busy) {
    out.push(el('button', {
      class: 'secondary',
      onclick: () => {
        if (confirm('Forget the pending transaction? Do it only if Etherscan shows it was dropped or replaced.')) {
          forget(`${step}-tx`)
          render()
        }
      },
    }, 'Forget the pending transaction'))
  }
  return out
}

function simulationLine(sim, extra = '') {
  if (!sim) return []
  return [sim.ok
    ? el('p', {}, mark(true), `Simulation passed${extra}: ${sim.gas} gas, at most ≈ ${sim.cost} ETH.`)
    : el('p', {}, mark(false), `Simulation failed: ${sim.error}`)]
}

function renderPlan() {
  const p = plan
  const regCost = p.register.simulation?.ok ? Number(p.register.simulation.cost) : 0
  const linkCost = p.link?.simulation?.ok ? Number(p.link.simulation.cost) : 0
  const card = el('section', { class: 'card step' }, el('h2', {}, '1. Plan'),
    rows([
      ['Name', `${p.name} (${p.network.label})`],
      ['Owner', addressLink(p.owner)],
      ['Resolver', addressLink(p.resolver)],
      ['ERC-8004 registry', addressLink(p.registry)],
      ['agentURI', p.agentUri ? link(p.agentUri, p.agentUri) : '—'],
      ['Owner balance', `${p.ethBalance} ETH`],
      ['Estimated cost', regCost + linkCost ? `≈ ${(regCost + linkCost).toFixed(6)} ETH at most (${Number(p.maxFeeGwei).toFixed(2)} gwei)` : null],
    ]))
  card.append(p.file.ok
    ? el('p', {}, mark(true), `The registration file is valid: registration-v1, ENS service ${p.name}.`)
    : el('p', {}, mark(false), `The registration file failed its checks: ${p.file.problems.join('; ')}`))
  if (p.pending) card.append(el('p', { class: 'warn' }, 'A transaction from the owner is pending on the node: wait for it.'))
  card.append(el('p', { class: 'muted' }, 'Everything here is read live from the chain; only the contract addresses come from src/network.js.'))
  return card
}

function renderRegister() {
  const r = plan.register
  const card = el('section', { class: 'card step' }, el('h2', {}, '2. Register in ERC-8004'))
  if (r.done) {
    card.append(el('p', {}, mark(true), `Registered as agent ${r.agent.agentId}.`))
    card.append(el('p', {}, mark(true), `ownerOf(${r.agent.agentId}) is the owner.`))
    card.append(el('p', {}, mark(r.agent.uriOk), `tokenURI(${r.agent.agentId}) = ${r.agent.tokenUri}`))
    if (r.agent.others.length) card.append(el('p', { class: 'warn' }, `The owner also holds agent(s) ${r.agent.others.join(', ')}.`))
    if (r.blocked) card.append(el('p', { class: 'bad' }, r.blocked))
  } else if (r.tx) {
    card.append(el('p', { class: 'muted' }, 'Checked first: the owner has no agent in the registry (balanceOf and Registered events agree).'))
    card.append(...simulationLine(r.simulation, r.simulation?.ok ? ` (would be agent ${r.simulation.agentId})` : ''))
    card.append(...txBlock('register', r.tx, { label: r.tx.call, contract: 'ERC-8004 IdentityRegistry', buttonText: 'Register Vero\'s agent' }))
  } else if (r.blocked) {
    card.append(el('p', { class: 'bad' }, r.blocked))
  }
  card.append(...renderMessages('register'))
  return card
}

function renderLink() {
  const l = plan.link
  const card = el('section', { class: 'card step' }, el('h2', {}, '3. Link the ENS name (ENSIP-25)'))
  if (!l) {
    card.append(el('p', { class: 'muted' }, 'After step 2.'))
    return card
  }
  card.append(rows([
    ['agentId', l.predicted ? `${l.agentId} (predicted: the real one comes from step 2's receipt)` : l.agentId],
    ['ENSIP-25 record', mono(l.key)],
    ['Its value now', l.current.link ? `"${l.current.link}"` : 'not set'],
  ]))
  if (l.contextChanges) {
    card.append(el('p', {}, el('strong', {}, 'New agent-context, in full:')), el('pre', {}, l.context))
  } else {
    card.append(el('p', {}, mark(true), 'agent-context already cites the key: unchanged.'))
  }
  if (!l.sets.length) {
    card.append(el('p', {}, mark(true), 'The records are already set.'))
  } else {
    card.append(el('p', {}, el('strong', {}, 'Records to set:')),
      el('ul', {}, ...l.sets.map((s) => el('li', {}, mono(`${s.key} = ${s.key === 'agent-context' ? '(the text above)' : `"${s.value}"`}`)))))
    if (l.note) card.append(el('p', { class: 'warn' }, l.note))
    card.append(...simulationLine(l.simulation, ', then the records read back as planned'))
    const tx = l.txs[0]
    if (tx) {
      const label = tx.functionName === 'multicall'
        ? `multicall(${tx.sets.map((s) => `setText(${plan.name}, ${s.key}, …)`).join(', ')})`
        : `setText(${plan.name}, ${tx.sets[0].key}, …)`
      if (l.txs.length > 1) card.append(el('p', { class: 'warn' }, `Transaction 1 of ${l.txs.length}: the next one appears after it is confirmed.`))
      card.append(...txBlock('link', tx, { label, contract: `the resolver of ${plan.name}`, buttonText: 'Set the records' }))
    } else if (l.blocked) {
      card.append(el('p', { class: 'warn' }, l.blocked))
    }
  }
  card.append(...renderMessages('link'))
  return card
}

function renderFinal() {
  const card = el('section', { class: 'card step' }, el('h2', {}, '4. Final check'))
  if (!plan.final) {
    card.append(el('p', { class: 'muted' }, 'After steps 2 and 3.'))
    return card
  }
  card.append(el('ul', {}, ...plan.final.map((c) => el('li', {}, mark(c.ok), mono(c.label)))))
  if (plan.final.every((c) => c.ok)) {
    card.append(el('p', {}, `Done. The registration file lists agent ${plan.link.agentId} within 60 s (cache): `, link(plan.agentUri, plan.agentUri)))
  }
  card.append(el('button', { class: 'secondary', disabled: busy, onclick: refresh }, 'Read again'))
  return card
}

function render() {
  walletBox.replaceChildren(...renderWallet())
  if (planError) {
    stepsBox.replaceChildren(el('section', { class: 'card step' },
      el('h2', {}, 'Plan'),
      el('p', { class: 'bad' }, planError),
      el('p', { class: 'muted' }, 'Nothing is proposed until the plan can be read.'),
      el('button', { class: 'secondary', onclick: refresh }, 'Read again')))
    return
  }
  if (!plan) {
    stepsBox.replaceChildren(el('p', { class: 'muted' }, 'Reading the plan from the chain…'))
    return
  }
  stepsBox.replaceChildren(renderPlan(), renderRegister(), renderLink(), renderFinal())
}

// --- Start ---
render()
wallet = await discoverWallets()
if (wallet) {
  wallet.provider.on?.('accountsChanged', (accounts) => { account = accounts?.[0] || null; render() })
  wallet.provider.on?.('chainChanged', (id) => { chainId = parseInt(id, 16); render() })
}
await refresh()
await resumePending()
