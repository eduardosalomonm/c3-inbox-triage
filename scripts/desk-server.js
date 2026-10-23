#!/usr/bin/env node
'use strict';
const path = require('path');
const { Ledger } = require('../lib/ledger');
const { createServer } = require('../lib/desk-server');
const ledger = new Ledger(process.env.INBOX_DESK_DATA || path.join(__dirname, '..', '.inbox-desk-data'));
createServer({ ledger, key: process.env.INBOX_DESK_KEY }).listen(8787, process.env.INBOX_DESK_BIND || '127.0.0.1', () => {
  console.log('Inbox Desk authenticated panel ready on port 8787; no Gmail connection is opened by this service.');
});
