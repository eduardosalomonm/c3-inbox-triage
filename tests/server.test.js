'use strict';
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Ledger } = require('../lib/ledger');
const { createServer } = require('../lib/desk-server');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desk-http-'));
  const key = 'fictional-test-only-'.repeat(4);
  const ledger = new Ledger(dir);
  const server = createServer({ ledger, key });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const authorization = `Basic ${Buffer.from(`inboxdesk:${key}`).toString('base64')}`;
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization } })).status, 200);
    assert.equal((await fetch(`${url}/status`, { method: 'POST', headers: { authorization, 'content-type': 'application/x-www-form-urlencoded' }, body: 'ticket_key=TRIAGE-demo&status=Closed' })).status, 403);
    assert.equal((await fetch(`${url}/claim`, { method: 'POST', headers: { 'x-inbox-desk-key': key, origin: 'https://attacker.example', 'content-type': 'application/json' }, body: '{}' })).status, 403);
    const ticket = { ticket_key: 'TRIAGE-demo', source_message_id: 'demo', draft_status: 'Prepared - review' };
    const call = async (route, body) => fetch(url + route, { method: 'POST', headers: { 'x-inbox-desk-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const claim = await (await call('/claim', ticket)).json();
    assert.equal(claim.create_draft, true);
    assert.equal((await (await call('/claim', ticket)).json()).create_draft, false);
    assert.equal((await call('/complete', { ticket_key: claim.ticket_key, reservation: claim.reservation, draft_id: 'draft-demo' })).status, 200);
    assert.equal(ledger.get('TRIAGE-demo').draft_id, 'draft-demo');
    const page = await (await fetch(url, { headers: { authorization } })).text();
    const csrf = page.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    const form = new URLSearchParams({ csrf, ticket_key: 'TRIAGE-demo', status: 'Closed' });
    const updated = await fetch(`${url}/status`, { method: 'POST', redirect: 'manual', headers: { authorization, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: form });
    assert.equal(updated.status, 303);
    assert.equal(ledger.get('TRIAGE-demo').status, 'Closed');
    assert.equal((await fetch(`${url}/claim`, { method: 'POST', headers: { 'x-inbox-desk-key': key, 'content-type': 'application/json' }, body: 'x'.repeat(262145) })).status, 413);
    const malicious = { ...ticket, ticket_key: 'TRIAGE-xss', source_message_id: 'xss', title: '<script>alert(1)</script>', draft_body: '</pre><img src=x onerror=alert(1)>' };
    await call('/claim', malicious);
    const escaped = await (await fetch(url, { headers: { authorization } })).text();
    assert.ok(!escaped.includes('<script>'));
    assert.ok(!escaped.includes('<img'));
    assert.ok(escaped.includes('&lt;script&gt;'));
    // Health is for monitoring: authenticated, and it reports what blocks work.
    // The XSS ticket above and this one are both still unconfirmed.
    assert.equal((await fetch(`${url}/health`)).status, 401);
    const uncertain = await (await call('/claim', { ...ticket, ticket_key: 'TRIAGE-lost', source_message_id: 'lost' })).json();
    assert.equal(uncertain.create_draft, true);
    const health = await (await fetch(`${url}/health`, { headers: { 'x-inbox-desk-key': key } })).json();
    assert.deepEqual([health.ok, health.locked, health.needs_gmail_check], [false, false, 2]);

    // Reconciling from the panel keeps the operator on the view they came from.
    const reconciled = await fetch(`${url}/reconcile`, { method: 'POST', redirect: 'manual', headers: { authorization, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, ticket_key: 'TRIAGE-lost', action: 'confirm-existing', draft_id: 'r-found', view: 'check' }) });
    assert.equal(reconciled.status, 303);
    assert.equal(reconciled.headers.get('location'), '/?view=check');
    assert.equal(ledger.get('TRIAGE-lost').delivery_state, 'complete');
    const rejected = await fetch(`${url}/status`, { method: 'POST', headers: { authorization, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, ticket_key: 'TRIAGE-demo', status: 'Sent' }) });
    assert.equal(rejected.status, 409);
    assert.match((await rejected.json()).detail, /Invalid status/);
    console.log('✓ authenticated HTTP ledger: repeat delivery, completion, anonymous access and CSRF');
  } finally { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
