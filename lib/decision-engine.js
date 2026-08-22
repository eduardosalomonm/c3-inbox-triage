'use strict';

// Turns a classified message into a ticket with a proposed decision and, when a
// rule allows it, a ready-to-review reply. It never sends anything.
//
// Rules are data, not code: they live in config/operations.json so an operator
// adds a supplier policy without touching this file. See the "Decision rules"
// section of the README for the full grammar.
//
// Injected into an n8n Code node by scripts/build-workflows.js, so it must stay
// self-contained. extractAddress is duplicated from lib/classifier.js on purpose:
// a Code node cannot require() a local file.

function extractAddress(value) {
  if (!value) return '';
  if (Array.isArray(value)) return extractAddress(value[0]);
  if (typeof value === 'object') {
    if (Array.isArray(value.value) && value.value[0]?.address) {
      return String(value.value[0].address).toLowerCase();
    }
    if (value.address) return String(value.address).toLowerCase();
    if (value.text) return extractAddress(value.text);
  }
  return (String(value).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [''])[0].toLowerCase();
}

function plainHeader(value) {
  return String(value || '').replace(/^[^:]+:\s*/, '').trim();
}

function emailText(email) {
  return String(email.textPlain || email.text || email.snippet || '').slice(0, 12000);
}

function parseNumber(value) {
  const compact = String(value || '').replace(/\s/g, '');
  if (/^\d{1,3}(,\d{3})+$/.test(compact)) return Number(compact.replace(/,/g, ''));
  if (/^\d{1,3}(\.\d{3})+$/.test(compact)) return Number(compact.replace(/\./g, ''));
  return Number(compact.replace(',', '.'));
}

// A space only continues a number when it groups exact thousands ("5 000").
// Allowing any whitespace made a pasted tier table ("MOQ 500 1000 5000") read as
// one huge number, which could cross a rejection threshold and propose declining
// a supplier whose real minimum was fine.
const QUANTITY = '([\\d][\\d.,]*(?:\\s\\d{3}(?!\\d))*)';

const QUANTITY_PATTERNS = [
  new RegExp(`MOQ(?:\\s+(?:is|of))?[^\\d]{0,35}${QUANTITY}`, 'i'),
  new RegExp(`minimum order(?: quantity)?[^\\d]{0,35}${QUANTITY}`, 'i'),
];

function extractMoq(text, extraPatterns) {
  const patterns = [
    ...QUANTITY_PATTERNS,
    ...(extraPatterns || []).map((source) => new RegExp(source.replace('{{QUANTITY}}', QUANTITY), 'i')),
  ];
  for (const pattern of patterns) {
    const match = String(text || '').match(pattern);
    if (!match) continue;
    const parsed = parseNumber(match[1]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function domainGroups(policies) {
  return policies.domains || {};
}

function groupForDomain(domain, policies) {
  const groups = domainGroups(policies);
  return Object.keys(groups).find((name) => (groups[name] || []).includes(domain)) || null;
}

function render(template, context) {
  return String(template || '').replace(/\{\{(\w+)\}\}/g, (whole, key) => (
    context[key] === undefined || context[key] === null ? whole : String(context[key])
  ));
}

function everyMatches(patterns, text) {
  return (patterns || []).every((source) => new RegExp(source, 'i').test(text));
}

function someMatches(patterns, text) {
  return (patterns || []).some((source) => new RegExp(source, 'i').test(text));
}

// A rule matches only when every condition it declares is satisfied. Conditions it
// does not declare are simply not checked, so a rule stays as narrow as written.
function ruleMatches(rule, context) {
  const when = rule.when || {};
  if (when.domain_group && when.domain_group !== context.group) return false;
  if (when.domains && !when.domains.includes(context.domain)) return false;
  if (when.all_match && !everyMatches(when.all_match, context.text)) return false;
  if (when.any_match && !someMatches(when.any_match, context.text)) return false;
  if (when.none_match && someMatches(when.none_match, context.text)) return false;
  if (when.moq_at_least !== undefined) {
    if (context.moq === null || context.moq < when.moq_at_least) return false;
  }
  if (when.moq_below !== undefined) {
    if (context.moq === null || context.moq >= when.moq_below) return false;
  }
  return true;
}

function baseTicket(email, sender, business, counterparty, policies) {
  const subject = plainHeader(email.subject || email.headers?.subject);
  const now = new Date().toISOString();
  return {
    ticket_key: `TRIAGE-${email.id}`,
    created_at: now,
    updated_at: now,
    business,
    counterparty,
    partner_type: 'Not applicable',
    due_date: '',
    status: 'Needs human decision',
    needs_review: true,
    source_message_id: String(email.id || ''),
    source_thread_id: String(email.threadId || email.id || ''),
    source_subject: subject,
    source_from: sender,
    draft_status: 'Not required',
    draft_id: '',
    draft_to: sender,
    draft_subject: `${policies.visible_draft_prefix || 'DRAFT — '}${subject}`,
    draft_body: '',
    matched_rule: '',
  };
}

function buildDecision(email, policies) {
  const sender = extractAddress(email.from || email.headers?.from);
  if (!sender || sender === String(policies.mailbox || '').toLowerCase()) return null;

  const domain = sender.split('@').pop();
  const group = groupForDomain(domain, policies);
  // Only messages from a declared domain group enter the decision layer. Anything
  // else is left to classification and labelling alone.
  if (!group) return null;

  const text = emailText(email);
  const context = {
    group,
    domain,
    sender,
    text,
    moq: extractMoq(text, policies.quantity_patterns),
    subject: plainHeader(email.subject || email.headers?.subject),
    owner_name: policies.owner_name || 'the team',
  };

  const fallback = (policies.fallbacks || {})[group] || policies.default_fallback || {};
  const ticket = baseTicket(
    email, sender,
    fallback.business || policies.default_business || 'Unclassified',
    fallback.counterparty || 'Other',
    policies,
  );

  const rule = (policies.rules || []).find((candidate) => ruleMatches(candidate, context));

  if (!rule) {
    return {
      ...ticket,
      title: render(fallback.title || 'Decide how to answer: {{subject}}', context),
      next_action: render(
        fallback.next_action
          || 'Human review required: no approved policy matches this message. Record the decision before writing a reply.',
        context,
      ),
    };
  }

  const decided = {
    ...ticket,
    business: rule.business || ticket.business,
    counterparty: rule.counterparty || ticket.counterparty,
    matched_rule: rule.id || '',
    title: render(rule.title, context),
    next_action: render(rule.next_action, context),
  };

  // A rule without a draft is still a useful decision: it tells the operator what
  // to do without pretending to know how to word it.
  if (rule.draft) {
    decided.draft_status = 'Prepared - review';
    decided.draft_body = render(rule.draft, context);
    decided.status = 'Proposed decision - review';
  }

  return decided;
}

module.exports = {
  buildDecision, extractAddress, extractMoq, ruleMatches, render, groupForDomain,
};
