'use strict';

// One configuration seam for every installation-wide Node caller. Loading,
// merging and validating live here so the CLI tools and workflow generator cannot
// disagree about what a safe installation looks like.

const fs = require('fs');
const path = require('path');

const { COUNTERPARTIES } = require('./classifier');
const { loadRules } = require('./load-rules');
const { labelIdReport, labelPrefix, LABEL_ID, PLACEHOLDER_ID } = require('./labels');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN = /^(?=.{1,253}$)(?!-)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PREFIX = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;
const TEMPLATE_KEYS = new Set(['domain', 'sender', 'subject', 'moq', 'owner_name']);
const QUANTITY_TOKEN = '[\\d][\\d.,]*(?:\\s\\d{3}(?!\\d))*';
const CONTACT_KEYS = new Set([
  'name', 'addresses', 'domains', 'business', 'counterparty',
  'partner_type', 'sensitivity', 'allow_ai_body',
]);
const RULE_KEYS = new Set([
  'id', 'description', 'when', 'business', 'counterparty', 'title', 'next_action', 'draft',
]);
const CONDITION_KEYS = new Set([
  'domain_group', 'domains', 'all_match', 'any_match', 'none_match', 'moq_at_least', 'moq_below',
]);

class ConfigurationError extends Error {
  constructor(problems) {
    super(`Configuration is invalid:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigurationError';
    this.problems = problems;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function isRealDate(value) {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function rejectUnknownKeys(value, allowed, location, problems) {
  for (const key of Object.keys(value || {})) {
    if (!allowed.has(key)) problems.push(`${location}.${key}: unknown field`);
  }
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigurationError([`${label}: cannot read valid JSON from ${file} (${error.message})`]);
  }
}

function validateStringArray(value, location, problems, options = {}) {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(`${location}: expected a non-empty array`);
    return [];
  }
  const seen = new Set();
  value.forEach((entry, index) => {
    if (!isNonEmptyString(entry)) {
      problems.push(`${location}[${index}]: expected a non-empty string`);
      return;
    }
    const normalised = entry.toLowerCase();
    if (seen.has(normalised)) problems.push(`${location}: duplicate value "${entry}"`);
    seen.add(normalised);
    if (options.format && !options.format.test(entry)) {
      problems.push(`${location}[${index}]: "${entry}" is not a valid ${options.name}`);
    }
  });
  return value;
}

function validateKeywordMap(value, location, problems, allowedKeys) {
  if (!isObject(value) || Object.keys(value).length === 0) {
    problems.push(`${location}: expected a non-empty object`);
    return;
  }
  for (const [key, keywords] of Object.entries(value)) {
    if (allowedKeys && !allowedKeys.has(key)) problems.push(`${location}.${key}: unknown category`);
    validateStringArray(keywords, `${location}.${key}`, problems);
  }
}

function validateRegex(source, location, problems) {
  if (!isNonEmptyString(source)) {
    problems.push(`${location}: expected a non-empty regular expression`);
    return;
  }
  try {
    // Configuration regexes are always evaluated case-insensitively by the engine.
    new RegExp(source, 'i');
  } catch (error) {
    problems.push(`${location}: invalid regular expression (${error.message})`);
  }
}

function validateTemplate(value, location, problems, required = false) {
  if (required && !isNonEmptyString(value)) {
    problems.push(`${location}: expected a non-empty template`);
    return;
  }
  if (value === undefined) return;
  if (typeof value !== 'string') {
    problems.push(`${location}: expected a string`);
    return;
  }
  for (const match of value.matchAll(/\{\{(\w+)\}\}/g)) {
    if (!TEMPLATE_KEYS.has(match[1])) problems.push(`${location}: unknown placeholder {{${match[1]}}}`);
  }
}

function validateRules(rules, problems) {
  if (!isObject(rules)) {
    problems.push('rules: expected an object');
    return { businesses: new Set(), partnerTypes: new Set() };
  }

  validateKeywordMap(rules.business_keywords, 'rules.business_keywords', problems);
  validateKeywordMap(
    rules.counterparty_keywords,
    'rules.counterparty_keywords',
    problems,
    new Set(COUNTERPARTIES),
  );
  validateKeywordMap(rules.partner_keywords, 'rules.partner_keywords', problems);

  const businesses = new Set(Object.keys(rules.business_keywords || {}));
  for (const [location, value] of [
    ['rules.shared_business', rules.shared_business],
    ['rules.fallback_business', rules.fallback_business],
  ]) {
    if (!isNonEmptyString(value)) problems.push(`${location}: expected a non-empty string`);
    else businesses.add(value);
  }
  const partnerTypes = new Set([...Object.keys(rules.partner_keywords || {}), 'Not applicable']);

  if (!Array.isArray(rules.known_contacts)) {
    problems.push('rules.known_contacts: expected an array');
    return { businesses, partnerTypes };
  }

  const identities = new Map();
  const names = new Set();
  rules.known_contacts.forEach((contact, index) => {
    const location = `rules.known_contacts[${index}]`;
    if (!isObject(contact)) {
      problems.push(`${location}: expected an object`);
      return;
    }
    rejectUnknownKeys(contact, CONTACT_KEYS, location, problems);
    if (!isNonEmptyString(contact.name)) problems.push(`${location}.name: expected a non-empty string`);
    else if (names.has(contact.name.toLowerCase())) problems.push(`${location}.name: duplicate contact name "${contact.name}"`);
    else names.add(contact.name.toLowerCase());

    if (!businesses.has(contact.business)) problems.push(`${location}.business: unknown business "${contact.business}"`);
    if (!COUNTERPARTIES.includes(contact.counterparty)) {
      problems.push(`${location}.counterparty: unknown counterparty "${contact.counterparty}"`);
    }
    if (contact.partner_type !== undefined && !partnerTypes.has(contact.partner_type)) {
      problems.push(`${location}.partner_type: unknown partner type "${contact.partner_type}"`);
    }
    if (contact.allow_ai_body !== undefined && typeof contact.allow_ai_body !== 'boolean') {
      problems.push(`${location}.allow_ai_body: expected a boolean`);
    }

    const addresses = contact.addresses || [];
    const domains = contact.domains || [];
    if (!Array.isArray(addresses)) problems.push(`${location}.addresses: expected an array`);
    if (!Array.isArray(domains)) problems.push(`${location}.domains: expected an array`);
    if ((!Array.isArray(addresses) || addresses.length === 0)
      && (!Array.isArray(domains) || domains.length === 0)) {
      problems.push(`${location}: declare at least one address or domain`);
    }

    for (const [kind, values, pattern, name] of [
      ['addresses', addresses, EMAIL, 'email address'],
      ['domains', domains, DOMAIN, 'domain'],
    ]) {
      if (!Array.isArray(values)) continue;
      values.forEach((identity, identityIndex) => {
        if (!isNonEmptyString(identity) || !pattern.test(identity)) {
          problems.push(`${location}.${kind}[${identityIndex}]: "${identity}" is not a valid ${name}`);
          return;
        }
        const key = `${kind}:${identity.toLowerCase()}`;
        if (identities.has(key)) {
          problems.push(`${location}.${kind}[${identityIndex}]: identity also belongs to ${identities.get(key)}`);
        } else {
          identities.set(key, location);
        }
      });
    }
  });

  return { businesses, partnerTypes };
}

function validatePolicies(policies, context, problems) {
  if (!isObject(policies)) {
    problems.push('policies: expected an object');
    return;
  }

  if (!isNonEmptyString(policies.mailbox) || !EMAIL.test(policies.mailbox)) {
    problems.push('policies.mailbox: expected a valid email address');
  }
  if (!isNonEmptyString(policies.owner_name)) problems.push('policies.owner_name: expected a non-empty string');
  if (!isNonEmptyString(policies.intake_since) || !isRealDate(policies.intake_since)) {
    problems.push('policies.intake_since: expected a real date in YYYY-MM-DD format');
  }
  if (policies.default_business !== undefined && !context.businesses.has(policies.default_business)) {
    problems.push(`policies.default_business: unknown business "${policies.default_business}"`);
  }

  const groups = isObject(policies.domains) ? policies.domains : {};
  if (Object.keys(groups).length === 0) problems.push('policies.domains: declare at least one domain group');
  const domainOwners = new Map();
  for (const [group, domains] of Object.entries(groups)) {
    validateStringArray(domains, `policies.domains.${group}`, problems, { format: DOMAIN, name: 'domain' });
    if (!Array.isArray(domains)) continue;
    for (const domain of domains) {
      if (!isNonEmptyString(domain)) continue;
      const normalised = domain.toLowerCase();
      if (domainOwners.has(normalised)) {
        problems.push(`policies.domains.${group}: "${domain}" already belongs to group "${domainOwners.get(normalised)}"`);
      } else {
        domainOwners.set(normalised, group);
      }
    }
  }

  const quantityPatterns = Array.isArray(policies.quantity_patterns) ? policies.quantity_patterns : [];
  quantityPatterns.forEach((source, index) => {
    validateRegex(
      typeof source === 'string' ? source.replace('{{QUANTITY}}', QUANTITY_TOKEN) : source,
      `policies.quantity_patterns[${index}]`,
      problems,
    );
  });
  if (policies.quantity_patterns !== undefined && !Array.isArray(policies.quantity_patterns)) {
    problems.push('policies.quantity_patterns: expected an array');
  }

  if (!Array.isArray(policies.rules)) {
    problems.push('policies.rules: expected an array');
    return;
  }

  const ruleIds = new Set();
  policies.rules.forEach((rule, index) => {
    const location = `policies.rules[${index}]`;
    if (!isObject(rule)) {
      problems.push(`${location}: expected an object`);
      return;
    }
    rejectUnknownKeys(rule, RULE_KEYS, location, problems);
    if (!isNonEmptyString(rule.id)) problems.push(`${location}.id: expected a non-empty string`);
    else if (ruleIds.has(rule.id)) problems.push(`${location}.id: duplicate rule id "${rule.id}"`);
    else ruleIds.add(rule.id);

    if (!isObject(rule.when) || Object.keys(rule.when).length === 0) {
      problems.push(`${location}.when: declare at least one condition`);
    } else {
      rejectUnknownKeys(rule.when, CONDITION_KEYS, `${location}.when`, problems);
      if (rule.when.domain_group && !groups[rule.when.domain_group]) {
        problems.push(`${location}.when.domain_group: unknown group "${rule.when.domain_group}"`);
      }
      if (rule.when.domains !== undefined) {
        const domains = validateStringArray(
          rule.when.domains,
          `${location}.when.domains`,
          problems,
          { format: DOMAIN, name: 'domain' },
        );
        for (const domain of domains) {
          const owner = domainOwners.get(String(domain).toLowerCase());
          if (!owner) problems.push(`${location}.when.domains: "${domain}" is outside the intake domains`);
          if (rule.when.domain_group && owner && owner !== rule.when.domain_group) {
            problems.push(`${location}.when.domains: "${domain}" belongs to "${owner}", not "${rule.when.domain_group}"`);
          }
        }
      }
      for (const key of ['all_match', 'any_match', 'none_match']) {
        if (rule.when[key] === undefined) continue;
        const patterns = validateStringArray(rule.when[key], `${location}.when.${key}`, problems);
        patterns.forEach((source, patternIndex) => validateRegex(
          source,
          `${location}.when.${key}[${patternIndex}]`,
          problems,
        ));
      }
      for (const key of ['moq_at_least', 'moq_below']) {
        if (rule.when[key] !== undefined
          && (typeof rule.when[key] !== 'number' || !Number.isFinite(rule.when[key]) || rule.when[key] < 0)) {
          problems.push(`${location}.when.${key}: expected a non-negative number`);
        }
      }
      if (typeof rule.when.moq_at_least === 'number' && typeof rule.when.moq_below === 'number'
        && rule.when.moq_at_least >= rule.when.moq_below) {
        problems.push(`${location}.when: moq_at_least must be lower than moq_below when both are present`);
      }
    }

    if (rule.business !== undefined && !context.businesses.has(rule.business)) {
      problems.push(`${location}.business: unknown business "${rule.business}"`);
    }
    if (rule.counterparty !== undefined && !COUNTERPARTIES.includes(rule.counterparty)) {
      problems.push(`${location}.counterparty: unknown counterparty "${rule.counterparty}"`);
    }
    validateTemplate(rule.title, `${location}.title`, problems, true);
    validateTemplate(rule.next_action, `${location}.next_action`, problems, true);
    validateTemplate(rule.draft, `${location}.draft`, problems);
  });

  const fallbacks = isObject(policies.fallbacks) ? policies.fallbacks : {};
  if (policies.fallbacks !== undefined && !isObject(policies.fallbacks)) {
    problems.push('policies.fallbacks: expected an object');
  }
  for (const [group, fallback] of Object.entries(fallbacks)) {
    const location = `policies.fallbacks.${group}`;
    if (!groups[group]) problems.push(`${location}: no matching domain group`);
    if (!isObject(fallback)) {
      problems.push(`${location}: expected an object`);
      continue;
    }
    if (fallback.business !== undefined && !context.businesses.has(fallback.business)) {
      problems.push(`${location}.business: unknown business "${fallback.business}"`);
    }
    if (fallback.counterparty !== undefined && !COUNTERPARTIES.includes(fallback.counterparty)) {
      problems.push(`${location}.counterparty: unknown counterparty "${fallback.counterparty}"`);
    }
    validateTemplate(fallback.title, `${location}.title`, problems);
    validateTemplate(fallback.next_action, `${location}.next_action`, problems);
  }
  if (policies.default_fallback !== undefined) {
    if (!isObject(policies.default_fallback)) problems.push('policies.default_fallback: expected an object');
    else {
      validateTemplate(policies.default_fallback.title, 'policies.default_fallback.title', problems);
      validateTemplate(policies.default_fallback.next_action, 'policies.default_fallback.next_action', problems);
    }
  }
}

// profilePrefix is what the profile itself declares; rules.label_prefix may only
// be the base default, which operations.json is allowed to override.
function validateLabels(rules, policies, profilePrefix, problems) {
  if (!isObject(rules) || !isObject(policies)) return;
  for (const [location, value] of [['rules.label_prefix', rules.label_prefix], ['policies.label_prefix', policies.label_prefix]]) {
    if (value !== undefined && (typeof value !== 'string' || !PREFIX.test(value))) {
      problems.push(`${location}: use letters, digits, spaces, "-" or "_" (no "/"), up to 40 characters`);
    }
  }
  if (profilePrefix && policies.label_prefix && profilePrefix !== policies.label_prefix) {
    problems.push(`label_prefix: profile says "${profilePrefix}" but operations says "${policies.label_prefix}"; keep one`);
  }
  if (policies.gmail_label_ids === undefined) return;
  if (!isObject(policies.gmail_label_ids)) {
    problems.push('policies.gmail_label_ids: expected an object of label name → Gmail label ID');
    return;
  }
  for (const [name, id] of Object.entries(policies.gmail_label_ids)) {
    // An empty value is "not mapped yet" and is reported as a warning instead.
    if (id === '') continue;
    if (typeof id !== 'string' || !LABEL_ID.test(id) || PLACEHOLDER_ID.test(id)) {
      problems.push(`policies.gmail_label_ids["${name}"]: "${id}" is not a Gmail label ID (they look like Label_123)`);
    }
  }
}

// Not errors: the demo and a fresh setup are valid before Gmail is connected.
// They are what stops workflow 01 at run time, so doctor reports them up front.
function configurationWarnings(rules, policies) {
  const report = labelIdReport(rules, policies);
  const warnings = [];
  if (report.missing.length) {
    warnings.push(`${report.missing.length} of ${report.needed.length} Gmail labels have no ID in gmail_label_ids; `
      + 'workflow 01 stops before labelling until they do. Run: npm run labels');
  }
  if (report.unused.length) {
    warnings.push(`gmail_label_ids has entries this configuration never applies: ${report.unused.join(', ')}`);
  }
  return warnings;
}

function loadConfiguration(options = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..'));
  const liveRules = 'config/classification.rules.json';
  const livePolicies = 'config/operations.json';
  const rulesFile = options.rulesFile || process.env.TRIAGE_RULES
    || (fs.existsSync(path.join(root, liveRules)) ? liveRules : 'config/profiles/example-store.json');
  const policiesFile = options.policiesFile || process.env.TRIAGE_POLICIES
    || (fs.existsSync(path.join(root, livePolicies)) ? livePolicies : 'config/operations.example.json');
  const baseFile = options.baseFile || 'config/base.generic.json';
  const paths = {
    rules: path.resolve(root, rulesFile),
    policies: path.resolve(root, policiesFile),
    base: path.resolve(root, baseFile),
  };

  let rules;
  try {
    rules = loadRules(paths.rules, paths.base);
  } catch (error) {
    throw new ConfigurationError([`rules: cannot read valid JSON from ${paths.rules} (${error.message})`]);
  }
  const policies = readJson(paths.policies, 'policies');
  const problems = [];
  const context = validateRules(rules, problems);
  validatePolicies(policies, context, problems);
  validateLabels(rules, policies, isObject(rules) ? readJson(paths.rules, 'rules').label_prefix : undefined, problems);
  if (problems.length) throw new ConfigurationError(problems);

  // The prefix may be declared in either file. Resolve it once here so the
  // classifier and the label steps of the workflow can never use different ones.
  const resolved = { ...rules, label_prefix: labelPrefix(rules, policies) };
  return { rules: resolved, policies, paths, warnings: configurationWarnings(resolved, policies) };
}

module.exports = { loadConfiguration, ConfigurationError };
