'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { buildDecision, extractMoq, render, ruleMatches } = require('../lib/decision-engine');

const policies = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'config/operations.example.json'), 'utf8'),
);
const email = (overrides) => ({
  id: 'message-1', threadId: 'thread-1', from: 'Person <person@stranger.example>',
  subject: 'Example', textPlain: '', ...overrides,
});

// --- quantity parsing ---------------------------------------------------------
assert.equal(extractMoq('Our MOQ is 4,000 jars'), 4000);
assert.equal(extractMoq('minimum order quantity is 5.000 units'), 5000);
assert.equal(extractMoq('MOQ of 5 000 units'), 5000, 'space-grouped thousands');
// A pasted tier table must not fuse into one number: the real minimum is 500, and
// an automatic rejection against 50010005000 would be false.
assert.equal(extractMoq('Our MOQ is 500 1000 5000 depending on tier.'), 500,
  'consecutive tiers must not concatenate');
assert.equal(extractMoq('No minimum stated'), null);
console.log('✓ quantity extraction, including the pasted-tier-table case');

// --- rule matching ------------------------------------------------------------
const context = { group: 'supplier', domain: 'x.example', text: 'sample credited toward production', moq: 1000 };
assert.equal(ruleMatches({ when: { domain_group: 'supplier' } }, context), true);
assert.equal(ruleMatches({ when: { domain_group: 'accounting' } }, context), false);
assert.equal(ruleMatches({ when: { all_match: ['sample', 'credited'] } }, context), true);
assert.equal(ruleMatches({ when: { all_match: ['sample', 'missing'] } }, context), false);
assert.equal(ruleMatches({ when: { none_match: ['sample'] } }, context), false);
assert.equal(ruleMatches({ when: { moq_at_least: 4000 } }, context), false);
assert.equal(ruleMatches({ when: { moq_below: 4000 } }, context), true);
// A threshold cannot be satisfied by a message with no quantity at all.
assert.equal(ruleMatches({ when: { moq_at_least: 1 } }, { ...context, moq: null }), false);
assert.equal(ruleMatches({}, context), true, 'a rule with no conditions matches anything');
console.log('✓ rule conditions combine with AND and ignore what they do not declare');

assert.equal(render('Hi {{owner_name}} about {{subject}}', { owner_name: 'Sam', subject: 'X' }), 'Hi Sam about X');
assert.equal(render('{{unknown}}', {}), '{{unknown}}', 'an unknown placeholder is left visible, not blanked');
console.log('✓ template rendering leaves unknown placeholders visible');

// --- end to end ---------------------------------------------------------------
const highMoq = buildDecision(email({
  from: 'sales@fillcraft.example', subject: 'Quote',
  textPlain: 'Our minimum order quantity is 5,000 units.',
}), policies);
assert.equal(highMoq.matched_rule, 'supplier-moq-above-validation-volume');
assert.match(highMoq.next_action, /5000/);
assert.equal(highMoq.draft_status, 'Prepared - review');
assert.equal(highMoq.status, 'Proposed decision - review');

// The same supplier with a workable minimum must NOT be declined.
const okMoq = buildDecision(email({
  from: 'sales@fillcraft.example', subject: 'Quote',
  textPlain: 'Our minimum order quantity is 500 units.',
}), policies);
assert.notEqual(okMoq.matched_rule, 'supplier-moq-above-validation-volume');
assert.equal(okMoq.status, 'Needs human decision');
assert.equal(okMoq.draft_body, '');
console.log('✓ a high minimum is declined and a workable one is escalated, not declined');

const sample = buildDecision(email({
  from: 'tessa@verdanlabs.example', subject: 'Sample',
  textPlain: 'The sample is 480 EUR, credited toward production. Minimum order 1,000 units.',
}), policies);
assert.equal(sample.matched_rule, 'supplier-sample-credited-to-production');
assert.match(sample.draft_body, /proforma/i);
assert.match(sample.draft_body, new RegExp(policies.owner_name));

const accounting = buildDecision(email({
  from: 'accounts@bookkeepers.example', subject: 'VAT',
  textPlain: 'The difference will be regularised in the current quarter, no amended returns needed.',
}), policies);
assert.equal(accounting.matched_rule, 'accounting-vat-regularisation-agreed');
assert.equal(accounting.counterparty, 'Accounting');
assert.match(accounting.draft_subject, /^DRAFT — /);

// An unmatched message from a known group still becomes a ticket, with no draft.
const unmatched = buildDecision(email({
  from: 'accounts@bookkeepers.example', subject: 'Something new',
  textPlain: 'A new question I would like to review with you.',
}), policies);
assert.equal(unmatched.matched_rule, '');
assert.equal(unmatched.status, 'Needs human decision');
assert.equal(unmatched.draft_body, '');
assert.match(unmatched.title, /Something new/);
console.log('✓ unmatched mail from a known group becomes a ticket without a draft');

// Nothing outside the declared domain groups enters the decision layer, and the
// mailbox never answers itself.
assert.equal(buildDecision(email({ from: 'other@stranger.example' }), policies), null);
assert.equal(buildDecision(email({ from: policies.mailbox }), policies), null);
console.log('✓ undeclared senders and the mailbox itself are ignored');

// Every rule in the shipped config must be exercised by the demo inbox. Without
// this, neutralising the wording of one fixture quietly left a rule unreachable:
// the demo still ran, the suite still passed, and one rule had simply stopped
// firing. A rule nobody exercises is a rule nobody knows is broken.
const inbox = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples/inbox.json'), 'utf8'));
const fired = new Set(
  inbox.map((message) => buildDecision(message, policies))
    .filter(Boolean)
    .map((decision) => decision.matched_rule)
    .filter(Boolean),
);
const unexercised = policies.rules.map((rule) => rule.id).filter((id) => !fired.has(id));
assert.deepEqual(unexercised, [],
  `these rules never fire on examples/inbox.json, so nothing proves they work:\n  ${unexercised.join('\n  ')}`);
// And the fallback path has to be exercised too, not just the happy rules.
assert.ok(inbox.map((message) => buildDecision(message, policies))
  .some((decision) => decision && !decision.matched_rule),
'the demo inbox should include a message that no rule matches');
console.log(`✓ all ${policies.rules.length} configured rules and the fallback fire on the demo inbox`);

// Traceability: every ticket points back at its message and thread.
assert.equal(highMoq.source_message_id, 'message-1');
assert.equal(highMoq.source_thread_id, 'thread-1');
assert.ok(highMoq.ticket_key.startsWith('TRIAGE-'));
console.log('✓ every ticket keeps message and thread traceability');
