'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Single durable ledger. Lock is never expired automatically: a stopped writer
// must be investigated before removing its lock. No unsafe retry of Gmail writes.
class Ledger {
  constructor(directory) {
    this.directory = directory;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = path.join(directory, 'tickets.json');
    this.lock = path.join(directory, 'writer.lock');
  }
  read() { return fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}; }
  transaction(change) {
    try { fs.mkdirSync(this.lock, { mode: 0o700 }); } catch { throw new Error('Ledger locked; retry later or investigate stopped writer'); }
    try {
      const rows = this.read();
      const result = change(rows);
      const temp = path.join(this.directory, `write-${crypto.randomUUID()}.tmp`);
      const fd = fs.openSync(temp, 'wx', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(rows)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temp, this.file);
      const dir = fs.openSync(this.directory, 'r');
      try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      return result;
    } finally { fs.rmdirSync(this.lock); }
  }
  // A lock that outlives its writer blocks every later write; the panel warns.
  isLocked() { return fs.existsSync(this.lock); }
  get(key) { return this.read()[key]; }
  list() { return Object.values(this.read()); }
  claim(ticket) {
    if (!ticket || !/^TRIAGE-[A-Za-z0-9_-]{1,200}$/.test(ticket.ticket_key || '')
      || !ticket.source_message_id || ticket.ticket_key !== `TRIAGE-${ticket.source_message_id}`) throw new Error('Invalid ticket identity');
    return this.transaction((rows) => {
      const old = rows[ticket.ticket_key];
      if (old && old.delivery_state !== 'retry-approved') return { ...old, create_draft: false };
      const create = ticket.draft_status === 'Prepared - review';
      const row = { ...ticket, reservation: crypto.randomUUID(),
        delivery_state: create ? 'reserved-uncertain' : 'complete', draft_id: '',
        reserved_at: new Date().toISOString() };
      rows[ticket.ticket_key] = row;
      return { ...row, create_draft: create };
    });
  }
  complete(key, reservation, draftId) {
    return this.transaction((rows) => {
      const row = rows[key];
      if (!row || row.reservation !== reservation || !/^[A-Za-z0-9_-]{1,200}$/.test(draftId || '')) throw new Error('Invalid completion');
      if (row.delivery_state === 'complete' && row.draft_id !== draftId) throw new Error('Conflicting draft; reconciliation required');
      row.delivery_state = 'complete'; row.draft_id = draftId; row.draft_status = 'Created - review';
      return row;
    });
  }
  reconcile(key, action, draftId) {
    return this.transaction((rows) => {
      const row = rows[key];
      if (!row || row.delivery_state !== 'reserved-uncertain') throw new Error('Only uncertain reservations can be reconciled');
      if (action === 'confirm-existing' && /^[A-Za-z0-9_-]{1,200}$/.test(draftId || '')) {
        row.draft_id = draftId; row.draft_status = 'Created - review'; row.delivery_state = 'complete';
      } else if (action === 'confirmed-no-draft') row.delivery_state = 'retry-approved';
      else throw new Error('Confirm existing draft ID or explicitly confirm no draft exists');
      row.reconciled_at = new Date().toISOString(); return row;
    });
  }
  updateStatus(key, status) {
    if (!['Needs human decision', 'Approved', 'Closed'].includes(status)) throw new Error('Invalid status');
    return this.transaction((rows) => {
      if (!rows[key]) throw new Error('Unknown ticket');
      rows[key].status = status; rows[key].updated_at = new Date().toISOString(); return rows[key];
    });
  }
}
module.exports = { Ledger };
