'use strict';
const http = require('http');
const crypto = require('crypto');
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const equal = (a, b) => { const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// What a person must do next, in reading order. Unconfirmed Gmail writes come
// first because they block that ticket until someone checks Gmail.
const STAGES = [
  { id: 'check', label: 'Check Gmail', test: (row) => row.delivery_state === 'reserved-uncertain' },
  { id: 'decide', label: 'To decide', test: (row) => !['Approved', 'Closed'].includes(row.status) },
  { id: 'approved', label: 'Approved', test: (row) => row.status === 'Approved' },
  { id: 'closed', label: 'Closed', test: () => true },
];
const VIEWS = [
  { id: 'open', label: 'Open', stages: ['check', 'decide', 'approved'] },
  { id: 'check', label: 'Check Gmail', stages: ['check'] },
  { id: 'decide', label: 'To decide', stages: ['decide'] },
  { id: 'approved', label: 'Approved', stages: ['approved'] },
  { id: 'closed', label: 'Closed', stages: ['closed'] },
  { id: 'all', label: 'All', stages: STAGES.map((stage) => stage.id) },
];

const stageOf = (row) => STAGES.find((stage) => stage.test(row)).id;
const when = (value) => (value && !Number.isNaN(Date.parse(value)) ? `${new Date(value).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '');
// Gmail IDs are hexadecimal; anything else (fixtures, demo data) gets no link.
const gmailId = (value) => /^[0-9a-f]{10,32}$/i.test(String(value || ''));

function deliveryText(row) {
  if (row.delivery_state === 'reserved-uncertain') return 'Draft write not confirmed: check Gmail before doing anything else';
  if (row.delivery_state === 'retry-approved') return 'Cleared for one new draft attempt on the next run';
  if (row.draft_id) return 'Draft waiting in Gmail Drafts';
  if (row.draft_status === 'Prepared - review') return 'Draft prepared, not yet in Gmail';
  return 'No draft: this needs your reply';
}

function summarise(rows) {
  const counts = Object.fromEntries(STAGES.map((stage) => [stage.id, 0]));
  for (const row of rows) counts[stageOf(row)] += 1;
  return counts;
}

function statusForm(row, csrf, view) {
  const actions = [['Approved', 'Approve'], ['Closed', 'Close'], ['Needs human decision', 'Reopen']]
    .filter(([status]) => status !== row.status);
  return `<form method="post" action="/status" class="actions"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="ticket_key" value="${esc(row.ticket_key)}"><input type="hidden" name="view" value="${esc(view)}">${actions.map(([status, label]) => `<button name="status" value="${esc(status)}"${status === 'Approved' ? ' class="primary"' : ''}>${label}</button>`).join('')}</form>`;
}

function reconcileForm(row, csrf, view) {
  return `<form method="post" action="/reconcile" class="reconcile"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="ticket_key" value="${esc(row.ticket_key)}"><input type="hidden" name="view" value="${esc(view)}"><p><strong>A previous run may already have created this draft.</strong> Wait until no workflow is running, then look in Gmail Drafts for “${esc(row.draft_subject)}”. Never decide from a timeout alone.</p><label>Draft ID, if you found it <input name="draft_id" aria-label="Existing Gmail draft ID" placeholder="r-123…"></label><select name="action" aria-label="Reconciliation decision"><option value="confirm-existing">I found this draft in Gmail</option><option value="confirmed-no-draft">I checked: there is NO draft, allow one retry</option></select><button>Record what I verified</button></form>`;
}

function card(row, csrf, view) {
  const stage = stageOf(row);
  const links = [
    gmailId(row.source_thread_id) ? `<a href="https://mail.google.com/mail/u/0/#all/${esc(row.source_thread_id)}" target="_blank" rel="noopener noreferrer">Open conversation in Gmail</a>` : '',
    row.draft_id ? '<a href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noopener noreferrer">Open Gmail Drafts</a>' : '',
  ].filter(Boolean).join(' · ');
  return `<article class="stage-${stage}"><div class="meta"><span class="pill">${esc(STAGES.find((s) => s.id === stage).label)}</span><span>${esc(row.business)} · ${esc(row.counterparty)}</span><span>${esc(when(row.created_at || row.reserved_at))}</span></div><h2>${esc(row.title || row.source_subject || row.ticket_key)}</h2><dl><dt>From</dt><dd>${esc(row.source_from || 'unknown sender')}</dd><dt>Subject</dt><dd>${esc(row.source_subject)}</dd><dt>Rule</dt><dd>${row.matched_rule ? esc(row.matched_rule) : 'No rule matched — your decision'}</dd><dt>Reply</dt><dd>${esc(deliveryText(row))}</dd></dl><p class="next"><strong>Next step:</strong> ${esc(row.next_action)}</p>${row.draft_body ? `<details><summary>Read the prepared reply</summary><pre>${esc(row.draft_body)}</pre></details>` : ''}${links ? `<p class="links">${links}</p>` : ''}${stage === 'check' ? reconcileForm(row, csrf, view) : statusForm(row, csrf, view)}</article>`;
}

function renderPanel(rows, csrf, options = {}) {
  const view = VIEWS.find((item) => item.id === options.view) || VIEWS[0];
  const counts = summarise(rows);
  const order = (row) => STAGES.findIndex((stage) => stage.id === stageOf(row));
  const visible = rows
    .filter((row) => view.stages.includes(stageOf(row)))
    .sort((a, b) => order(a) - order(b) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const total = (item) => item.stages.reduce((sum, id) => sum + counts[id], 0);
  const tabs = VIEWS.map((item) => `<a href="/?view=${item.id}"${item === view ? ' aria-current="page"' : ''}>${esc(item.label)} <b>${total(item)}</b></a>`).join('');
  const notices = [
    options.locked ? '<p class="notice danger"><strong>The ticket store is locked.</strong> A writer stopped mid-write, so new tickets and drafts are refused. Stop the workflows and follow “Delivery safety and recovery” in SETUP.md before removing <code>writer.lock</code>.</p>' : '',
    counts.check ? `<p class="notice warn"><strong>${counts.check} ticket${counts.check === 1 ? '' : 's'} need${counts.check === 1 ? 's' : ''} a Gmail check.</strong> A draft may or may not exist; the next runs will not touch ${counts.check === 1 ? 'it' : 'them'} until you record what you found.</p>` : '',
    options.demo ? '<p class="notice">Demo mode: fictional tickets in a temporary store. Nothing is connected to Gmail.</p>' : '',
  ].join('');
  const empty = rows.length
    ? `<p class="empty">Nothing in “${esc(view.label)}”.</p>`
    : '<p class="empty">No tickets yet. Run workflow 02 manually in n8n, or try <code>npm run desk:demo</code> to see the panel with fictional data.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Inbox Desk</title><style>
:root{--bg:#071318;--card:#13262d;--line:#35535b;--text:#eaf6f5;--muted:#9fb9bd;--accent:#55dfbd;--info:#79d4e8;--warn:#f2c46d;--danger:#ff8a80}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,sans-serif}header,main{max-width:1040px;margin:auto;padding:20px 16px}
h1{color:var(--accent);margin:0}header p{margin:4px 0;color:var(--muted)}nav{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
nav a{color:var(--text);text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:6px 14px}nav a[aria-current]{background:var(--accent);color:#04201a;border-color:var(--accent)}nav b{margin-left:4px}
article{background:var(--card);padding:20px;margin:16px 0;border-radius:16px;overflow-wrap:anywhere;border-left:6px solid var(--line)}
.stage-check{border-left-color:var(--warn)}.stage-decide{border-left-color:var(--info)}.stage-approved{border-left-color:var(--accent)}
.meta{display:flex;flex-wrap:wrap;gap:12px;color:var(--muted);font-size:14px}.pill{background:#0b1c22;border-radius:999px;padding:0 10px;color:var(--text)}
h2{margin:8px 0;font-size:20px}dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px;margin:8px 0}dt{color:var(--muted)}dd{margin:0}
.next{background:#0b1c22;border-radius:10px;padding:10px 12px}pre{white-space:pre-wrap;background:#0b1c22;padding:12px;border-radius:10px}
a{color:var(--info)}.links{font-size:15px}form{border-top:1px solid var(--line);margin-top:14px;padding-top:12px}.actions{display:flex;flex-wrap:wrap;gap:8px}
button,input,select{font:inherit;padding:8px 12px;max-width:100%;border-radius:8px}button{background:#20414a;color:var(--text);border:1px solid var(--line);cursor:pointer}button.primary,.reconcile button{background:var(--accent);color:#04201a;border:0}
.reconcile label{display:block;margin:8px 0}.reconcile input,.reconcile select{display:block;margin:6px 0;width:100%;box-sizing:border-box}
.notice{border-radius:12px;padding:12px 14px;background:#10303a}.warn{background:#3a2f12}.danger{background:#43191a}.empty{color:var(--muted)}code{overflow-wrap:anywhere}
</style></head><body><header><h1>Inbox Desk</h1><p>Classification, decisions and drafts. Sending always stays with you.</p><p>${rows.length} ticket${rows.length === 1 ? '' : 's'} · ${counts.check + counts.decide} waiting for you</p><nav aria-label="Ticket views">${tabs}</nav></header><main>${notices}${visible.map((row) => card(row, csrf, view.id)).join('') || empty}</main></body></html>`;
}

function createServer({ ledger, key, demo = false }) {
  if (typeof key !== 'string' || key.length < 32 || /^replace-/i.test(key)) throw new Error('INBOX_DESK_KEY must be a non-placeholder secret of at least 32 characters');
  const csrf = crypto.randomBytes(32).toString('hex');
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    const reply = (status, value, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(value) : value); };
    const machine = equal(req.headers['x-inbox-desk-key'], key);
    const browser = equal(req.headers.authorization, `Basic ${Buffer.from(`inboxdesk:${key}`).toString('base64')}`);
    if (!machine && !browser) { res.setHeader('WWW-Authenticate', 'Basic realm="Inbox Desk", charset="UTF-8"'); return reply(401, { error: 'Authentication required' }); }
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return reply(403, { error: 'Origin rejected' });
    const url = new URL(req.url, 'http://inbox-desk.invalid');
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        const counts = summarise(ledger.list());
        return reply(200, { ok: !ledger.isLocked() && counts.check === 0, locked: ledger.isLocked(), needs_gmail_check: counts.check, to_decide: counts.decide });
      }
      if (req.method === 'GET' && url.pathname === '/' && browser) {
        let rows;
        try { rows = ledger.list(); } catch {
          return reply(500, '<!doctype html><meta charset="utf-8"><title>Inbox Desk</title><p>The ticket store could not be read. Stop the workflows, back up the data volume and inspect <code>tickets.json</code>; see SETUP.md.</p>', 'text/html; charset=utf-8');
        }
        return reply(200, renderPanel(rows, csrf, { view: url.searchParams.get('view'), locked: ledger.isLocked(), demo }), 'text/html; charset=utf-8');
      }
      if (req.method !== 'POST') return reply(404, { error: 'Not found' });
      let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 262144) return reply(413, { error: 'Request too large' }); }
      if (['/claim', '/complete'].includes(url.pathname)) {
        if (!machine || req.headers.origin || !String(req.headers['content-type']).startsWith('application/json')) return reply(403, { error: 'Machine credentials and JSON required' });
        const data = JSON.parse(body);
        return reply(200, url.pathname === '/claim' ? ledger.claim(data) : ledger.complete(data.ticket_key, data.reservation, data.draft_id));
      }
      const data = Object.fromEntries(new URLSearchParams(body));
      if (!browser || !equal(data.csrf, csrf)) return reply(403, { error: 'CSRF token required' });
      if (url.pathname === '/status') ledger.updateStatus(data.ticket_key, data.status);
      else if (url.pathname === '/reconcile') ledger.reconcile(data.ticket_key, data.action, data.draft_id);
      else return reply(404, { error: 'Not found' });
      const view = VIEWS.some((item) => item.id === data.view) ? data.view : 'open';
      res.writeHead(303, { Location: `/?view=${view}` }); res.end();
    } catch (error) {
      reply(409, { error: 'Operation rejected; inspect local setup or reconciliation state', detail: String(error.message || '').slice(0, 200) });
    }
  });
}
module.exports = { createServer, renderPanel, summarise };
