'use strict';
const http = require('http');
const crypto = require('crypto');
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const equal = (a, b) => { const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function renderPanel(rows, csrf) {
  const cards = rows.map((row) => `<article><small>${esc(row.business)} · ${esc(row.counterparty)}</small><h2>${esc(row.title || row.source_subject || row.ticket_key)}</h2><p>${esc(row.next_action)}</p><p>Delivery: ${esc(row.delivery_state)} · Draft: ${esc(row.draft_id || 'not confirmed')}</p><details><summary>Prepared reply</summary><pre>${esc(row.draft_body)}</pre></details><form method="post" action="/status"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="ticket_key" value="${esc(row.ticket_key)}"><select name="status" aria-label="Ticket status">${['Needs human decision','Approved','Closed'].map((s) => `<option${s === row.status ? ' selected' : ''}>${s}</option>`).join('')}</select><button>Save status</button></form>${row.delivery_state === 'reserved-uncertain' ? `<form method="post" action="/reconcile"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="ticket_key" value="${esc(row.ticket_key)}"><p>A previous write may have created a draft. Inspect Gmail before reconciling. Never retry based on a timeout alone.</p><input name="draft_id" aria-label="Existing Gmail draft ID" placeholder="Existing draft ID"><select name="action" aria-label="Reconciliation decision"><option value="confirm-existing">I verified this draft exists</option><option value="confirmed-no-draft">I verified NO draft exists; allow one retry</option></select><button>Record verified decision</button></form>` : ''}</article>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Inbox Desk</title><style>body{margin:0;background:#071318;color:#eaf6f5;font:16px/1.6 system-ui}header,main{max-width:1040px;margin:auto;padding:24px}h1{color:#55dfbd}article{background:#13262d;padding:24px;margin:20px 0;border-radius:18px}small{color:#79d4e8}pre{white-space:pre-wrap;overflow-wrap:anywhere}article{overflow-wrap:anywhere}button,input,select{font:inherit;padding:10px;margin:5px;max-width:95%}button{background:#55dfbd;border:0;border-radius:8px}form{border-top:1px solid #35535b;margin-top:16px;padding-top:12px}</style></head><body><header><h1>Inbox Desk</h1><p>Classification, decisions and drafts. Sending stays with you.</p><p>${rows.length} tickets · authenticated local review</p></header><main>${cards || '<p>No tickets yet. Start with the fictional CLI demo, then configure your own local workflow.</p>'}</main></body></html>`;
}

function createServer({ ledger, key }) {
  if (typeof key !== 'string' || key.length < 32 || /^replace-/i.test(key)) throw new Error('INBOX_DESK_KEY must be a non-placeholder secret of at least 32 characters');
  const csrf = crypto.randomBytes(32).toString('hex');
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    const reply = (status, value, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(value) : value); };
    const machine = equal(req.headers['x-inbox-desk-key'], key);
    const browser = equal(req.headers.authorization, `Basic ${Buffer.from(`inboxdesk:${key}`).toString('base64')}`);
    if (!machine && !browser) { res.setHeader('WWW-Authenticate', 'Basic realm="Inbox Desk", charset="UTF-8"'); return reply(401, { error: 'Authentication required' }); }
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return reply(403, { error: 'Origin rejected' });
    try {
      if (req.method === 'GET' && req.url === '/' && browser) return reply(200, renderPanel(ledger.list(), csrf), 'text/html; charset=utf-8');
      if (req.method !== 'POST') return reply(404, { error: 'Not found' });
      let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 262144) return reply(413, { error: 'Request too large' }); }
      if (['/claim', '/complete'].includes(req.url)) {
        if (!machine || req.headers.origin || !String(req.headers['content-type']).startsWith('application/json')) return reply(403, { error: 'Machine credentials and JSON required' });
        const data = JSON.parse(body);
        return reply(200, req.url === '/claim' ? ledger.claim(data) : ledger.complete(data.ticket_key, data.reservation, data.draft_id));
      }
      const data = Object.fromEntries(new URLSearchParams(body));
      if (!browser || !equal(data.csrf, csrf)) return reply(403, { error: 'CSRF token required' });
      if (req.url === '/status') ledger.updateStatus(data.ticket_key, data.status);
      else if (req.url === '/reconcile') ledger.reconcile(data.ticket_key, data.action, data.draft_id);
      else return reply(404, { error: 'Not found' });
      res.writeHead(303, { Location: '/' }); res.end();
    } catch { reply(409, { error: 'Operation rejected; inspect local setup or reconciliation state' }); }
  });
}
module.exports = { createServer, renderPanel };
