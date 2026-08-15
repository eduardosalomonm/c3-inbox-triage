'use strict';

const assert = require('assert');
const path = require('path');
const { classifyEmail } = require('../lib/classifier');
const { loadRules } = require('../lib/load-rules');

const rules = loadRules(path.join(__dirname, '..', 'config/profiles/example-store.json'));
const classify = (overrides) => classifyEmail({ id: 'm', from: 'a@b.example', subject: '', textPlain: '', ...overrides }, rules);

// A known contact wins over keywords, and its body never reaches a model.
const accounting = classify({
  from: 'Accounts <accounts@bookkeepers.example>',
  subject: 'Quotation and minimum order',
  textPlain: 'Wholesale distributor pricing and lead time.',
});
assert.equal(accounting.counterparty, 'Accounting', 'identity must beat keywords');
assert.equal(accounting.allow_ai_body, false);
assert.equal(accounting.needs_review, true);
assert.match(accounting.classification_source, /^known_contact:/);
console.log('✓ a known contact beats keywords and its body stays local');

// Subdomains of a declared domain still match.
assert.equal(classify({ from: 'billing@eu.bookkeepers.example' }).counterparty, 'Accounting');
console.log('✓ subdomains of a known contact match');

const supplier = classify({
  from: 'sales@maker.example',
  subject: 'Quotation',
  textPlain: 'Our quote for the lip balm, minimum order 1000 units, lead time 8 weeks.',
});
assert.equal(supplier.counterparty, 'Supplier');
assert.equal(supplier.business, 'Cedar & Sage');
assert.equal(supplier.needs_review, false);
console.log('✓ a supplier is recognised by keywords');

const partner = classify({
  from: 'dana@retail.example',
  subject: 'Wholesale',
  textPlain: 'I am a distributor and would like wholesale pricing for your face oil.',
});
assert.equal(partner.counterparty, 'Partner');
assert.equal(partner.partner_type, 'Distribution/Wholesale');
assert.ok(partner.gmail_labels.includes('Triage/Partner/Distribution-Wholesale'));
console.log('✓ a partner gets its subtype label');

// Ambiguity is escalated rather than guessed.
const vague = classify({ from: 'someone@stranger.example', subject: 'Hi', textPlain: 'A question.' });
assert.equal(vague.counterparty, 'Other');
assert.equal(vague.needs_ai, true);
assert.equal(vague.needs_review, true);
assert.ok(vague.gmail_labels.includes('Triage/Status/Review'));
console.log('✓ an ambiguous message is escalated, not guessed');

// Regulatory mail is sensitive by construction.
const regulator = classify({
  from: 'notices@authority.example',
  subject: 'Official notice',
  textPlain: 'Registration dossier and applicable regulation for your product.',
});
assert.equal(regulator.counterparty, 'Government/Regulatory');
assert.equal(regulator.sensitivity, 'regulatory');
assert.equal(regulator.needs_review, true);
console.log('✓ regulatory mail is always flagged for review');

// A value outside the taxonomy must fail loudly rather than be written to Gmail.
assert.throws(() => classifyEmail(
  { id: 'x', from: 'z@z.example' },
  { ...rules, known_contacts: [{ name: 'bad', domains: ['z.example'], business: 'Cedar & Sage', counterparty: 'Made up' }] },
), /Counterparty not allowed/);
console.log('✓ a counterparty outside the taxonomy throws');

// The label prefix is configurable, because "Triage" is not everyone's naming.
const renamed = classifyEmail({ id: 'm', from: 'sales@maker.example', textPlain: 'quotation minimum order' },
  { ...rules, label_prefix: 'Ops' });
assert.ok(renamed.gmail_labels.every((label) => label.startsWith('Ops/')));
console.log('✓ the label prefix is configurable');
