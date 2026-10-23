#!/usr/bin/env node
'use strict';

// The review panel with fictional tickets, in a temporary store.
//
//   npm run desk:demo
//
// Runs the real decision engine over examples/inbox.json, puts the tickets
// through the same ledger the workflows use, and serves the panel on loopback
// with a one-off password. No Gmail, no n8n, no Docker. The store is deleted on
// exit.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildDecision } = require('../lib/decision-engine');
const { loadConfiguration } = require('../lib/configuration');
const { Ledger } = require('../lib/ledger');
const { createServer } = require('../lib/desk-server');

const root = path.resolve(__dirname, '..');

// One ticket in each state a real operator meets, so every panel screen shows.
function seed(ledger) {
  const { policies } = loadConfiguration({
    root,
    rulesFile: 'config/profiles/example-store.json',
    policiesFile: 'config/operations.example.json',
  });
  const inbox = JSON.parse(fs.readFileSync(path.join(root, 'examples/inbox.json'), 'utf8'));
  const tickets = inbox.map((email) => buildDecision(email, policies)).filter(Boolean);
  let drafted = 0;
  tickets.forEach((ticket) => {
    const claim = ledger.claim(ticket);
    if (!claim.create_draft) return;
    drafted += 1;
    // Leave the second draft unconfirmed, as if n8n stopped after calling Gmail.
    if (drafted !== 2) ledger.complete(claim.ticket_key, claim.reservation, `demo-draft-${drafted}`);
  });
  const settled = ledger.list().filter((row) => row.delivery_state === 'complete' && row.draft_id);
  if (settled[0]) ledger.updateStatus(settled[0].ticket_key, 'Approved');
  if (settled[1]) ledger.updateStatus(settled[1].ticket_key, 'Closed');
  return tickets.length;
}

function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desk-demo-'));
  const cleanup = () => fs.rmSync(directory, { recursive: true, force: true });
  const ledger = new Ledger(directory);
  const count = seed(ledger);
  const key = crypto.randomBytes(24).toString('hex');
  const port = Number(process.env.INBOX_DESK_DEMO_PORT || 8788);
  const server = createServer({ ledger, key, demo: true });
  server.on('error', (error) => {
    cleanup();
    console.error(error.code === 'EADDRINUSE'
      ? `Port ${port} is busy. Try: INBOX_DESK_DEMO_PORT=8790 npm run desk:demo`
      : error.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Inbox Desk demo panel · ${count} fictional tickets · nothing is connected to Gmail\n`);
    console.log(`  Open      http://127.0.0.1:${port}`);
    console.log('  Username  inboxdesk');
    console.log(`  Password  ${key}   (one-off, for this demo only)\n`);
    console.log('Ctrl+C stops the demo and deletes its temporary store.');
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { server.close(); cleanup(); process.exit(0); });
  }
}

if (require.main === module) main();

module.exports = { seed };
