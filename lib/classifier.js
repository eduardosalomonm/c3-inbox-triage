'use strict';

// Deterministic email classifier. No dependencies, no network, no model.
//
// This file is injected verbatim into an n8n Code node by
// scripts/build-workflows.js, which strips the 'use strict' line and everything
// from module.exports onward. A Code node cannot resolve require() for a local
// file, so this module must stay self-contained. That is why a helper duplicated
// in lib/decision-engine.js is duplicated on purpose.

// Source of truth for the counterparty taxonomy. The extraction schema, the
// extractor prompt and the label list in the README all repeat these values;
// tests/taxonomy.test.js fails if any of them drifts from this array.
const COUNTERPARTIES = [
  'Accounting',
  'Supplier',
  'Partner',
  'Customer',
  'Government/Regulatory',
  'Newsletter',
  'Possible delete',
  'Security and access',
  'Platform',
  'Social media',
  'Bank/Finance',
  'Other',
];

const DEFAULT_LABEL_PREFIX = 'Triage';

function normalize(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function extractAddresses(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap(extractAddresses);
  if (typeof value === 'object') {
    if (Array.isArray(value.value)) return value.value.flatMap(extractAddresses);
    if (value.address) return [normalize(value.address).trim()];
    if (value.text) return extractAddresses(value.text);
    return [];
  }
  return (String(value).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [])
    .map((address) => normalize(address).trim());
}

function extractAddress(value) {
  return extractAddresses(value)[0] || '';
}

function keywordScore(text, keywords) {
  return (keywords || []).reduce((score, keyword) => {
    const term = normalize(keyword);
    return term && text.includes(term) ? score + 1 : score;
  }, 0);
}

// A tie is not a decision. When two groups score the same the message falls back
// to the neutral value and is escalated, instead of picking whichever happened to
// be first in the object.
function bestKeywordGroup(text, groups, fallback) {
  const ranked = Object.entries(groups || {})
    .map(([name, keywords]) => [name, keywordScore(text, keywords)])
    .sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] === 0) return { value: fallback, score: 0, tied: false };
  const tied = ranked.length > 1 && ranked[0][1] === ranked[1][1];
  return { value: tied ? fallback : ranked[0][0], score: ranked[0][1], tied };
}

function findKnownContact(participants, contacts) {
  return (contacts || []).find((contact) => {
    const addresses = (contact.addresses || []).map(extractAddress);
    const domains = (contact.domains || []).map(normalize);
    return participants.some((participant) => {
      const domain = participant.includes('@') ? participant.split('@').pop() : '';
      return addresses.includes(participant)
        || domains.some((candidate) => domain === candidate || domain.endsWith(`.${candidate}`));
    });
  });
}

function labelSlug(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\//g, '-')
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .replace(/-+/g, '-');
}

function classifyEmail(email, rules) {
  const prefix = rules.label_prefix || DEFAULT_LABEL_PREFIX;
  const fromAddresses = extractAddresses(email.from || email.headers?.from);
  const participants = [
    ...fromAddresses,
    ...extractAddresses(email.to || email.headers?.to),
    ...extractAddresses(email.cc || email.headers?.cc),
  ];
  const sender = fromAddresses[0] || '';
  const subject = email.subject || email.headers?.subject || '';
  const body = email.textPlain || email.text || email.snippet || '';
  const text = normalize([sender, subject, body].filter(Boolean).join('\n').slice(0, 8000));
  const known = findKnownContact(participants, rules.known_contacts);

  let business;
  let counterparty;
  let partnerType = 'Not applicable';
  let sensitivity = 'normal';
  let allowAiBody = true;
  let classificationSource = 'keywords';

  if (known) {
    business = known.business;
    counterparty = known.counterparty;
    partnerType = known.partner_type || 'Not applicable';
    sensitivity = known.sensitivity || 'normal';
    allowAiBody = known.allow_ai_body !== false;
    classificationSource = `known_contact:${known.name}`;
  } else {
    business = bestKeywordGroup(text, rules.business_keywords, rules.fallback_business || 'Unclassified').value;
    counterparty = bestKeywordGroup(text, rules.counterparty_keywords, 'Other').value;

    if (counterparty === 'Partner') {
      partnerType = bestKeywordGroup(text, rules.partner_keywords, 'Collaboration').value;
    }
    if (counterparty === 'Government/Regulatory') sensitivity = 'regulatory';
  }

  const allowedBusinesses = [
    ...Object.keys(rules.business_keywords || {}),
    rules.shared_business || 'Both',
    rules.fallback_business || 'Unclassified',
  ];
  if (!allowedBusinesses.includes(business)) throw new Error(`Business not allowed: ${business}`);
  if (!COUNTERPARTIES.includes(counterparty)) throw new Error(`Counterparty not allowed: ${counterparty}`);

  // Anything the rules could not settle confidently goes to a human, and so does
  // anything financial, regulatory or flagged for deletion. Escalating is cheap;
  // a wrong automatic answer to a supplier is not.
  const needsAi = !known && (business === (rules.fallback_business || 'Unclassified') || counterparty === 'Other');
  const needsReview = !allowAiBody
    || sensitivity !== 'normal'
    || needsAi
    || counterparty === 'Possible delete';

  const gmailLabels = [
    `${prefix}/Business/${labelSlug(business)}`,
    `${prefix}/Group/${labelSlug(counterparty)}`,
  ];
  if (counterparty === 'Partner') gmailLabels.push(`${prefix}/Partner/${labelSlug(partnerType)}`);
  if (needsReview) gmailLabels.push(`${prefix}/Status/Review`);

  return {
    sender,
    participants,
    business,
    counterparty,
    partner_type: partnerType,
    sensitivity,
    allow_ai_body: allowAiBody,
    needs_ai: needsAi,
    needs_review: needsReview,
    classification_source: classificationSource,
    gmail_labels: gmailLabels,
    desired_labels: gmailLabels,
  };
}

module.exports = {
  classifyEmail, extractAddress, extractAddresses, normalize, labelSlug,
  COUNTERPARTIES, DEFAULT_LABEL_PREFIX,
};
