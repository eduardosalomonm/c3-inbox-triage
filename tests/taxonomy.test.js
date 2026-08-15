'use strict';

// The taxonomy is repeated in four places and drifts silently. In the project this
// was extracted from, the classifier grew to twelve counterparties while the
// schema and the prompt stayed at six, and the README documented six of the twelve
// labels the classifier asks Gmail for. A label the code requests and the operator
// never created does not fail a test; it fails in the real mailbox.
//
// lib/classifier.js is the source of truth. This checks the rest follow it.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { classifyEmail, COUNTERPARTIES, labelSlug, DEFAULT_LABEL_PREFIX } = require('../lib/classifier');
const { loadRules } = require('../lib/load-rules');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const schema = JSON.parse(read('schemas/extraction.schema.json'));
assert.deepEqual(schema.properties.counterparty.enum, COUNTERPARTIES,
  'schemas/extraction.schema.json does not match COUNTERPARTIES in lib/classifier.js');

const prompt = read('prompts/extractor-system.md');
for (const counterparty of COUNTERPARTIES) {
  assert.ok(prompt.includes(counterparty),
    `prompts/extractor-system.md does not offer the model the "${counterparty}" counterparty`);
}

const readme = read('README.md');
for (const counterparty of COUNTERPARTIES) {
  const label = `${DEFAULT_LABEL_PREFIX}/Group/${labelSlug(counterparty)}`;
  assert.ok(readme.includes(label), `README.md does not document the ${label} label`);
}

const base = JSON.parse(read('config/base.generic.json'));
assert.deepEqual(
  schema.properties.partner_type.enum.slice().sort(),
  [...Object.keys(base.partner_keywords), 'Not applicable'].sort(),
  'the schema partner types do not match config/base.generic.json',
);

// Every counterparty must be reachable, or it is decoration. Each one needs either
// a keyword group in the base config or an explicit escalation path in the code.
const ROUTED_WITHOUT_KEYWORDS = ['Other', 'Possible delete'];
for (const counterparty of COUNTERPARTIES) {
  if (ROUTED_WITHOUT_KEYWORDS.includes(counterparty)) continue;
  assert.ok(base.counterparty_keywords[counterparty],
    `config/base.generic.json has no keywords for "${counterparty}", so it can never be assigned`);
}

// The example profile must produce a system that actually classifies. Copied on its
// own, without merging the base, it has no counterparty_keywords and everything
// falls into "Other".
const rules = loadRules(path.join(root, 'config/profiles/example-store.json'));
const supplier = classifyEmail({
  id: 'm1',
  from: 'sales@maker.example',
  subject: 'Quotation and MOQ',
  textPlain: 'Our quotation for the face oil, the minimum order and the lead time.',
}, rules);
assert.equal(supplier.counterparty, 'Supplier',
  'the example profile merged with the base must recognise a supplier');
assert.equal(supplier.business, 'Cedar & Sage');
assert.ok(supplier.gmail_labels.includes('Triage/Group/Supplier'));

console.log(`✓ taxonomy in sync: ${COUNTERPARTIES.length} counterparties across code, schema, prompt and README`);
