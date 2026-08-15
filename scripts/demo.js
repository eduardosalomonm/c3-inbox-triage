#!/usr/bin/env node
'use strict';

// Zero-setup demo: no Gmail, no Docker, no n8n, no API key, no npm install.
//
//   node scripts/demo.js
//
// Runs the real classifier and the real decision engine over a fictional inbox so
// anyone can see what the project does before deciding whether to connect it to a
// mailbox. Every address below is on a reserved .example domain.

const path = require('path');
const fs = require('fs');
const { classifyEmail } = require('../lib/classifier');
const { buildDecision } = require('../lib/decision-engine');
const { loadRules } = require('../lib/load-rules');

const root = path.join(__dirname, '..');
const inbox = JSON.parse(fs.readFileSync(path.join(root, 'examples/inbox.json'), 'utf8'));
const rules = loadRules(path.join(root, 'config/profiles/example-store.json'));
const policies = JSON.parse(fs.readFileSync(path.join(root, 'config/operations.example.json'), 'utf8'));

const useColour = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, value) => (useColour ? `\u001b[${code}m${value}\u001b[0m` : value);
const bold = (value) => paint('1', value);
const dim = (value) => paint('2', value);
const green = (value) => paint('32', value);
const yellow = (value) => paint('33', value);

const wrap = (text, width, indent) => String(text)
  .split(/\s+/)
  .reduce((lines, word) => {
    const line = lines[lines.length - 1];
    if (line && `${line} ${word}`.length <= width) lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(word);
    return lines;
  }, [])
  .join(`\n${indent}`);

console.log(`\n${bold('Inbox triage demo')} ${dim('· fictional data, nothing leaves this machine')}\n`);

const counters = { review: 0, drafts: 0, decisions: 0 };

for (const email of inbox) {
  const classified = classifyEmail(email, rules);
  const decision = buildDecision(email, policies);

  if (classified.needs_review) counters.review += 1;
  if (decision) counters.decisions += 1;
  if (decision && decision.draft_body) counters.drafts += 1;

  const flag = classified.needs_review ? yellow('REVIEW') : green('AUTO  ');
  console.log(`${flag} ${bold(email.subject)}`);
  console.log(`       ${dim('from')}    ${classified.sender}`);
  console.log(`       ${dim('class')}   ${classified.business} · ${classified.counterparty}`
    + `${classified.partner_type !== 'Not applicable' ? ` · ${classified.partner_type}` : ''}`
    + ` ${dim(`(${classified.classification_source})`)}`);
  console.log(`       ${dim('labels')}  ${classified.gmail_labels.join('  ')}`);

  if (decision) {
    console.log(`       ${dim('action')}  ${wrap(decision.next_action, 66, ' '.repeat(15))}`);
    console.log(`       ${dim('rule')}    ${decision.matched_rule || dim('none matched — escalated to a human')}`);
    if (decision.draft_body) {
      const preview = decision.draft_body.split('\n').find((line) => line.trim() && !/^hello/i.test(line));
      console.log(`       ${dim('draft')}   ${dim('"' + wrap(preview, 60, ' '.repeat(15)).slice(0, 120) + '…"')}`);
    }
  }
  console.log();
}

console.log(dim('─'.repeat(72)));
console.log(`${inbox.length} messages · ${counters.review} flagged for review · `
  + `${counters.decisions} entered the decision layer · ${counters.drafts} drafts prepared`);
console.log(green('0 emails sent.') + dim(' The engine only ever prepares drafts; sending stays manual.\n'));
