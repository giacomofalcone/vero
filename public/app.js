// The page: send the message to /api/check and show the result card.
// Text from the server is always inserted as text (never as HTML).

const TITLES = { 'not-official': 'Not official', official: 'Official channels', caution: "Can't verify" }
const TONES = { 'not-official': 'red', official: 'green', caution: 'yellow' }
const ICON_PATHS = {
  red: '<circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/>',
  green: '<circle cx="12" cy="12" r="10"/><path d="M8 12.5l2.5 2.5L16 9.5"/>',
  yellow: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
}

const form = document.getElementById('check-form')
const textarea = document.getElementById('message')
const button = document.getElementById('submit')
const errorBox = document.getElementById('error')
const result = document.getElementById('result')

// Tiny DOM helper: el('p', { class: 'x' }, 'text', childNode, ...)
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  for (const child of children) if (child != null) node.append(child)
  return node
}

function icon(tone) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(k, v)
  }
  svg.innerHTML = ICON_PATHS[tone] // constant markup, not from the server
  return svg
}

function setBusy(busy) {
  button.disabled = busy
  button.textContent = busy ? 'Checking official records...' : 'Check message'
  form.setAttribute('aria-busy', String(busy))
}

function showError(message) {
  errorBox.textContent = message
  errorBox.hidden = false
}

// A company name was typed: its official contacts, no verdict and no verdict colors.
function renderContacts(data) {
  const title = el('h2', { tabindex: '-1' }, `${data.orgDisplay}'s official contacts`)
  const rows = data.officialChannels.flatMap(({ label, value }) => [el('dt', {}, label), el('dd', {}, value)])
  const source = el('p', { class: 'source' }, `Published by ${data.orgDisplay} in ${data.org}`)
  if (data.resolverUrl) {
    source.append(' · ', el('a', { href: data.resolverUrl, target: '_blank', rel: 'noopener noreferrer' }, 'View on Etherscan'))
  }
  const body = el('div', { class: 'card-body' },
    el('dl', { class: 'channels' }, ...rows),
    data.reminder ? el('p', { class: 'text' }, data.reminder) : null,
    source)
  result.replaceChildren(el('article', { class: 'card contacts' }, el('div', { class: 'band' }, el('div', {}, title)), body))
  result.hidden = false
  document.body.classList.add('has-result')
  title.focus()
}

function render(data) {
  if (data.kind === 'contacts') return renderContacts(data)
  const tone = TONES[data.verdict]
  const title = el('h2', { tabindex: '-1' }, TITLES[data.verdict])
  const how = data.via === 'channel' ? 'Identified as'
    : data.via === 'lookalike' ? 'Claims to be something that looks like' : 'Claims to be'
  const who = data.org ? el('p', { class: 'who' }, `${how} ${data.orgDisplay} (${data.org})`) : null

  const body = el('div', { class: 'card-body' }, el('p', { class: 'text' }, data.text))
  if (data.note) body.append(el('p', { class: 'note' }, data.note))

  if (data.reasons?.length) {
    body.append(el('details', { class: 'why' },
      el('summary', {}, 'Why?'),
      el('ul', {}, ...data.reasons.map((reason) => el('li', {}, reason)))))
  }

  if (data.org && data.officialChannels?.length) {
    const rows = data.officialChannels.flatMap(({ label, value }) => [el('dt', {}, label), el('dd', {}, value)])
    const source = el('p', { class: 'source' }, `Published by ${data.orgDisplay} in ${data.org}`)
    if (data.resolverUrl) {
      source.append(' · ', el('a', { href: data.resolverUrl, target: '_blank', rel: 'noopener noreferrer' }, 'View on Etherscan'))
    }
    body.append(el('section', { class: 'official' },
      el('h3', {}, `${data.orgDisplay}'s official channels`),
      el('dl', { class: 'channels' }, ...rows),
      source))
  }

  const card = el('article', { class: `card ${tone}` },
    el('div', { class: 'band' }, icon(tone), el('div', {}, title, who)),
    body)
  result.replaceChildren(card)
  result.hidden = false
  document.body.classList.add('has-result')
  title.focus()
}

async function check() {
  const message = textarea.value.trim()
  errorBox.hidden = true
  if (!message) {
    showError('Paste a message to check.')
    textarea.focus()
    return
  }
  setBusy(true)
  try {
    const response = await fetch('/api/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || 'Could not check right now. Please try again.')
    render(data)
  } catch (e) {
    showError(e instanceof TypeError ? 'Could not reach Vero. Check your connection and try again.' : e.message)
  } finally {
    setBusy(false)
  }
}

// Vero's ERC-8004 identity as the server checked it (src/identity.js), or null when the name cites none.
// The registry's address is the end of agentRegistry ("eip155:<chainId>:<address>").
function erc8004Value(id, explorer) {
  if (!id.verified) return 'not verified right now'
  const registry = id.agentRegistry?.match(/[0-9a-f]{40}$/i)?.[0]
  const agent = registry && explorer
    ? el('a', { href: `${explorer}/nft/0x${registry}/${id.agentId}`, target: '_blank', rel: 'noopener noreferrer' }, `agent ${id.agentId}`)
    : `agent ${id.agentId}`
  return el('span', {}, agent, ', linked with ENSIP-25 · verified both ways')
}

// "For developers and AI agents" and the bottom line: Vero's ENS name, MCP endpoint and
// ERC-8004 identity, read live by the server. If /api/agent doesn't answer, none of it appears.
async function showAgent() {
  const box = document.getElementById('agent')
  try {
    const agent = await (await fetch('/api/agent')).json()
    if (!agent.name) return
    const rows = [['ENS name', `${agent.name} (${agent.network})`]]
    if (agent.mcp) rows.push(['MCP endpoint', agent.mcp])
    if (agent.erc8004) rows.push(['ERC-8004', erc8004Value(agent.erc8004, agent.explorer)])
    box.replaceChildren(...rows.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]))
    box.hidden = false
    document.getElementById('agent-name').textContent = agent.name
    document.getElementById('agent-line').hidden = false
  } catch {
    // Nothing to show: the sentence above still explains it.
  }
}
showAgent()

// "Organizations Vero can check": the verified organizations read live by the server (/api/orgs).
// Selecting one checks its name, which shows its contacts card. If /api/orgs doesn't answer,
// the section doesn't appear.
async function showOrgs() {
  try {
    const response = await fetch('/api/orgs')
    if (!response.ok) return
    const orgs = await response.json()
    if (!Array.isArray(orgs) || orgs.length === 0) return
    const rows = orgs.map(({ name, display }) => {
      const pick = el('button', { type: 'button', class: 'link' }, display)
      pick.addEventListener('click', () => {
        if (button.disabled) return
        textarea.value = display
        check()
      })
      return el('li', {}, pick, el('span', { class: 'ens' }, name))
    })
    document.getElementById('org-list').replaceChildren(...rows)
    document.getElementById('orgs').hidden = false
  } catch {
    // Nothing to show.
  }
}
showOrgs()

form.addEventListener('submit', (event) => {
  event.preventDefault()
  check()
})

// Ctrl+Enter / Cmd+Enter also checks.
textarea.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !button.disabled) {
    event.preventDefault()
    check()
  }
})
