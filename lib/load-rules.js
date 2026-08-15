'use strict';

// Rule loading for the Node tools (CLI, demo and workflow sync).
//
// The classifier injected into n8n does NOT use this module: a Code node cannot
// require() a local file, so lib/classifier.js always receives an already-merged
// object. See the comment at the top of lib/classifier.js.
//
// Split of responsibilities:
//   config/base.generic.json  -> the reusable half (counterparties, partner types)
//   config/profiles/*.json    -> what belongs to one installation (businesses, contacts)
//
// The merge is shallow and per key: a key present in the profile replaces the base
// key outright. That is deliberate. The base's business_keywords are placeholders,
// and merging them into the real ones would turn "Business A" into a valid business.
//
// Without this merge a profile copied straight to classification.rules.json has no
// counterparty_keywords at all, so every unknown sender falls into "Other" and the
// whole keyword layer is dead without raising a single error.

const fs = require('fs');
const path = require('path');

const BASE_PATH = path.join(__dirname, '..', 'config', 'base.generic.json');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadRules(profilePath, basePath = BASE_PATH) {
  const profile = readJson(profilePath);
  if (!fs.existsSync(basePath)) return profile;
  return { ...readJson(basePath), ...profile };
}

module.exports = { loadRules, BASE_PATH };
