'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Ledger } = require('../lib/ledger');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desk-ledger-'));
const ticket = { ticket_key: 'TRIAGE-demo', source_message_id: 'demo', draft_status: 'Prepared - review', draft_body: 'Fictional reply' };
try {
  const first = new Ledger(dir).claim(ticket);
  assert.equal(first.create_draft, true);
  const restarted = new Ledger(dir);
  assert.equal(restarted.claim(ticket).create_draft, false, 'restart cannot repeat an uncertain Gmail write');
  restarted.complete(first.ticket_key, first.reservation, 'draft-demo');
  assert.equal(new Ledger(dir).claim(ticket).create_draft, false);
  assert.equal(restarted.get(first.ticket_key).draft_id, 'draft-demo');
  assert.throws(() => restarted.complete(first.ticket_key, 'wrong', 'draft-other'));
  const uncertain = { ...ticket, ticket_key: 'TRIAGE-crash', source_message_id: 'crash' };
  restarted.claim(uncertain); // Simulates crash after reservation, before/after Gmail.
  assert.equal(new Ledger(dir).claim(uncertain).create_draft, false);
  restarted.reconcile(uncertain.ticket_key, 'confirm-existing', 'draft-reconciled');
  assert.equal(restarted.claim(uncertain).create_draft, false);
  const absent = { ...ticket, ticket_key: 'TRIAGE-absent', source_message_id: 'absent' };
  restarted.claim(absent);
  restarted.reconcile(absent.ticket_key, 'confirmed-no-draft');
  assert.equal(restarted.claim(absent).create_draft, true);
  assert.equal(restarted.claim(absent).create_draft, false);
  assert.throws(() => restarted.claim({ ...ticket, source_message_id: '' }));
  fs.mkdirSync(path.join(dir, 'writer.lock'));
  assert.throws(() => restarted.claim(ticket), /locked/);
  fs.rmdirSync(path.join(dir, 'writer.lock'));
  console.log('✓ durable ledger: retry, restart and confirmed draft do not duplicate');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
