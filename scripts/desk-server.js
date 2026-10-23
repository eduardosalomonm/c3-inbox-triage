#!/usr/bin/env node
'use strict';
const path = require('path');
const { Ledger } = require('../lib/ledger');
const { createServer } = require('../lib/desk-server');

const key = process.env.INBOX_DESK_KEY;
if (typeof key !== 'string' || key.length < 32 || /^replace-/i.test(key)) {
  console.error('INBOX_DESK_KEY is missing or still the placeholder. Run `npm run setup` to create .env with a random key,');
  console.error('or set it yourself: openssl rand -hex 32. To look around without one, run `npm run desk:demo`.');
  process.exit(1);
}
const port = Number(process.env.INBOX_DESK_PORT || 8787);
const ledger = new Ledger(process.env.INBOX_DESK_DATA || path.join(__dirname, '..', '.inbox-desk-data'));
createServer({ ledger, key }).listen(port, process.env.INBOX_DESK_BIND || '127.0.0.1', () => {
  console.log(`Inbox Desk authenticated panel ready on port ${port}; no Gmail connection is opened by this service.`);
  if (ledger.isLocked()) console.log('⚠ writer.lock is present: writes are refused until it is investigated (SETUP.md, section 4).');
});
