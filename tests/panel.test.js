'use strict';

// The panel is where a person decides, so what it shows first and what it hides
// matter as much as the ledger behind it.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Ledger } = require('../lib/ledger');
const { renderPanel, summarise } = require('../lib/desk-server');
const { seed } = require('../scripts/desk-demo');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desk-panel-'));
try {
  const ledger = new Ledger(directory);
  const seeded = seed(ledger);
  const rows = ledger.list();
  assert.equal(rows.length, seeded);

  // The demo covers every state an operator meets.
  const counts = summarise(rows);
  assert.deepEqual(counts, { check: 1, decide: 2, approved: 1, closed: 1 });

  const open = renderPanel(rows, 'f'.repeat(64), { demo: true });
  assert.ok(open.includes('Demo mode'), 'demo data is labelled as such');
  assert.ok(open.includes('1 ticket needs a Gmail check'), 'uncertain writes are announced');
  assert.ok(open.indexOf('stage-check') < open.indexOf('stage-decide'), 'Gmail checks come before decisions');
  assert.ok(!open.includes('stage-closed'), 'the default view hides closed tickets');
  assert.ok(open.includes('No rule matched — your decision'), 'an unmatched ticket says so plainly');
  assert.ok(!open.includes('mail.google.com/mail/u/0/#all/thread-'), 'fixture IDs get no Gmail link');

  // A Gmail checking ticket offers only reconciliation, not Approve or Close.
  const check = renderPanel(rows, 'f'.repeat(64), { view: 'check' });
  assert.ok(check.includes('action="/reconcile"') && !check.includes('action="/status"'));

  const closed = renderPanel(rows, 'f'.repeat(64), { view: 'closed' });
  assert.ok(closed.includes('stage-closed') && closed.includes('value="Needs human decision"'), 'closed tickets can be reopened');
  assert.ok(renderPanel(rows, 'x', { view: 'nonsense' }).includes('aria-current="page">Open'), 'unknown view falls back to Open');

  // A real Gmail thread ID becomes a link; the lock gets a banner.
  const linked = renderPanel([{ ...rows[0], source_thread_id: '18c2f4a9b0e1d2c3' }], 'x', { locked: true });
  assert.ok(linked.includes('https://mail.google.com/mail/u/0/#all/18c2f4a9b0e1d2c3'));
  assert.ok(linked.includes('ticket store is locked'));

  assert.ok(renderPanel([], 'x').includes('npm run desk:demo'), 'an empty panel says how to get started');
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}

console.log('✓ panel: attention first, closed hidden, demo labelled, lock and uncertain writes announced');
