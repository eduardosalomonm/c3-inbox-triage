'use strict';

// Every Gmail label an installation can produce, derived from the same data the
// classifier uses. Workflow 01 needs a Gmail label ID for each of them, so the
// list a person creates in Gmail must come from the code, not from memory.

const { COUNTERPARTIES, DEFAULT_LABEL_PREFIX, labelSlug } = require('./classifier');

// Gmail user labels look like Label_123; system labels are upper-case words.
const LABEL_ID = /^[A-Za-z0-9_-]{1,200}$/;
const PLACEHOLDER_ID = /replace|paste|todo|xxx/i;

const unique = (values) => [...new Set(values)];

function labelPrefix(rules = {}, policies = {}) {
  return policies.label_prefix || rules.label_prefix || DEFAULT_LABEL_PREFIX;
}

// Labels the workflow writes, in a stable reading order. Each needs an ID.
function appliedLabels(rules, policies) {
  const prefix = labelPrefix(rules, policies);
  const businesses = unique([
    ...Object.keys(rules.business_keywords || {}),
    rules.shared_business || 'Both',
    rules.fallback_business || 'Unclassified',
  ]);
  const partnerTypes = unique([
    ...Object.keys(rules.partner_keywords || {}),
    'Collaboration',
    ...(rules.known_contacts || [])
      .filter((contact) => contact.counterparty === 'Partner' && contact.partner_type)
      .map((contact) => contact.partner_type),
  ]).filter((type) => type !== 'Not applicable');

  return unique([
    ...businesses.map((name) => `${prefix}/Business/${labelSlug(name)}`),
    ...COUNTERPARTIES.map((name) => `${prefix}/Group/${labelSlug(name)}`),
    ...partnerTypes.map((name) => `${prefix}/Partner/${labelSlug(name)}`),
    `${prefix}/Status/Review`,
    `${prefix}/Done`,
  ]);
}

// Everything to create in Gmail: the applied labels plus the intake label, which
// the workflow reads by name and therefore needs no ID.
function labelsToCreate(rules, policies) {
  return [`${labelPrefix(rules, policies)}/Process`, ...appliedLabels(rules, policies)];
}

// Compares the configured gmail_label_ids with what the workflow will ask for.
function labelIdReport(rules, policies) {
  const ids = policies.gmail_label_ids || {};
  const needed = appliedLabels(rules, policies);
  const usable = (value) => typeof value === 'string' && LABEL_ID.test(value) && !PLACEHOLDER_ID.test(value);
  return {
    needed,
    mapped: needed.filter((name) => usable(ids[name])),
    missing: needed.filter((name) => !usable(ids[name])),
    unused: Object.keys(ids).filter((name) => !needed.includes(name)),
  };
}

module.exports = {
  labelPrefix, appliedLabels, labelsToCreate, labelIdReport, LABEL_ID, PLACEHOLDER_ID,
};
