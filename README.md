# Inbox Desk

Email classification and reply drafts for n8n and Gmail.

Deterministic triage for a shared mailbox. It sorts mail on two axes, opens a
ticket with a proposed decision, and prepares a reply as a **Gmail draft**.

**It never sends anything.** There is no send or reply operation anywhere in the
workflows, and a test fails the build if one appears.

## See it work in 30 seconds

No Gmail, no Docker, no n8n, no API key, no `npm install`. Node 24 LTS or Node 26 and:

```bash
node scripts/demo.js
```

It runs the real classifier and the real decision engine over a fictional inbox:

```
REVIEW Manufacturing quotation
       from    sales@fillcraft.example
       class   Unclassified · Supplier (keywords)
       labels  Triage/Business/Unclassified  Triage/Group/Supplier  Triage/Status/Review
       action  Do not continue: the minimum order of 5000 units is above our
               validation volume. Reopen only with a substantially smaller pilot batch.
       rule    supplier-moq-above-validation-volume
       draft   "Thank you for the quotation. The minimum order of 5000 units is…"

────────────────────────────────────────────────────────────────────────
10 messages · 8 flagged for review · 5 entered the decision layer · 4 drafts prepared
0 emails sent.
```

Then see the review panel with the same fictional tickets, one in each state a
real operator meets (a draft waiting, a decision to make, a Gmail write to check):

```bash
npm run desk:demo
```

It prints a loopback address and a one-off password, and deletes its temporary
store when you stop it. The tests need nothing either:

```bash
npm test
```

## From zero to a supervised first run

| Step | Command | What it does |
|---|---|---|
| 1 | `npm run setup` | Creates your private profile, operations file and `.env` with two random keys. Never overwrites. |
| 2 | edit two JSON files | Your businesses and contacts; your mailbox, sender domains and decision rules. |
| 3 | `npm run doctor` | Read-only check of both files. Repeat until it reports no problems. |
| 4 | `npm run labels` | Lists the Gmail labels to create and the `gmail_label_ids` still missing. |
| 5 | `npm run build:workflows` | Generates the four n8n workflows from your configuration. |
| 6 | [SETUP.md](SETUP.md) | Docker, credentials, import, and the supervised acceptance checklist. |

Nothing in steps 1–5 contacts Gmail, starts a service or sends anything.

## Why it is built this way

**Rules before AI.** Known senders are matched locally by address or domain.
Unknown ones are scored by keyword. Only genuinely ambiguous mail is a candidate
for a model, and a contact marked `allow_ai_body: false` never has its body sent
anywhere. Most inboxes need no model at all, which also means no per-message cost.

**Two axes, not one flat list.** *Which business* a message belongs to and *who
the counterparty is* are different questions. A flat list forces you to choose,
and you lose the other answer.

**A tie is not a decision.** When two categories score equally the message falls
back to the neutral value and is escalated, instead of silently picking whichever
came first.

**Drafts, never sends.** Every reply lands in Gmail's Drafts for a human to read,
edit and send. Standalone drafts are created on purpose: a draft made with only a
`threadId` is counted inside the thread, but Gmail will not open the editor for it.

## The two axes

| Business | Group | Partner subtype |
|---|---|---|
| Cedar & Sage | Supplier | Not applicable |
| Northwind Labs | Partner | Logistics |
| Both | Accounting | Not applicable |

Businesses come from your own profile. The twelve groups are fixed, because the
extraction schema and the model prompt have to agree with them:

```text
Triage/Group/Accounting
Triage/Group/Supplier
Triage/Group/Partner
Triage/Group/Customer
Triage/Group/Government-Regulatory
Triage/Group/Newsletter
Triage/Group/Possible-delete
Triage/Group/Security-and-access
Triage/Group/Platform
Triage/Group/Social-media
Triage/Group/Bank-Finance
Triage/Group/Other
```

Plus the axis and status labels, and one per business and partner subtype you use:

```text
Triage/Process
Triage/Done
Triage/Status/Review
Triage/Business/<your business>
Triage/Partner/<subtype>
```

`Triage` is the default prefix; set `label_prefix` in `config/operations.json` to
change it (the profile may declare it instead, but not differently). You do not
need to work out this list by hand: `npm run labels` prints exactly the labels
your configuration can apply, and which of them still lack a Gmail label ID.
Workflow 01 refuses to label anything while an ID is missing, and says which.

## Configuration

The reusable base is combined with two private files copied from examples:

| File | Holds | In git |
|---|---|---|
| `config/base.generic.json` | Reusable half: counterparty and partner keywords | yes |
| `config/classification.rules.json` | Your businesses, contacts and shared/fallback names | no |
| `config/operations.json` | Mailbox, domain groups and decision rules | no |

```bash
npm run setup     # copies both examples and creates .env; never overwrites
npm run doctor
```

`lib/load-rules.js` merges the base under your profile: a key you define replaces
the base outright, and keys you omit come from the base. So a profile only needs
your businesses and contacts, never the whole taxonomy.

`npm run doctor` is a read-only preflight. It finds the two live files
automatically, validates them through the same interface used by the workflow
generator, and reports every problem together. It catches duplicate domains,
invalid email addresses and regexes, unknown categories or placeholders,
impossible dates, contradictory thresholds, rules that the Gmail intake query
can never reach, a conflicting label prefix and placeholder label IDs. It also
warns about labels that still have no ID. It does not start n8n, contact Gmail
or change files.

To keep several profiles outside the standard paths, select them explicitly:

```bash
TRIAGE_RULES=config/profiles/my-store.json \
TRIAGE_POLICIES=config/my-operations.json \
npm run doctor
```

Check a single message against your rules without connecting anything:

```bash
node scripts/classify-email.js message.json
```

It uses the same discovered and validated configuration as `doctor` and the
workflow generator. Pass a rules path as the second argument only when testing an
alternate profile; the selected operations file is still validated with it.

## Decision rules

Rules are data, not code. You add a supplier policy by editing JSON, and the
existing tests keep covering the engine.

```json
{
  "id": "supplier-moq-above-validation-volume",
  "when": { "domain_group": "supplier", "moq_at_least": 4000 },
  "business": "Northwind Labs",
  "counterparty": "Supplier",
  "title": "Decline the current proposal from {{domain}}",
  "next_action": "Do not continue: the minimum order of {{moq}} units is too large.",
  "draft": "Hello,\n\n…\n\nBest regards,\n{{owner_name}}"
}
```

Rules are evaluated top to bottom and **the first match wins**, so put the most
specific rule first. A rule matches only when every condition it declares holds;
conditions it does not declare are not checked.

| Condition | Matches when |
|---|---|
| `domain_group` | the sender's domain is in that group of `domains` |
| `domains` | the sender's domain is in this explicit list |
| `all_match` | every regex matches the body |
| `any_match` | at least one regex matches the body |
| `none_match` | no regex matches the body |
| `moq_at_least` | a quantity was found and is at or above this |
| `moq_below` | a quantity was found and is below this |

`{{domain}}`, `{{sender}}`, `{{subject}}`, `{{moq}}` and `{{owner_name}}` are
available in `title`, `next_action` and `draft`. The engine leaves an unknown
placeholder visible rather than silently blanking it, and `npm run doctor`
prevents that typo from reaching a generated workflow.

A rule with no `draft` is still useful: it records the decision without pretending
to know the wording. When no rule matches, the message becomes a ticket marked
**Needs human decision** with no draft at all.

## Authenticated local app and n8n setup

The operational panel is now Inbox Desk’s authenticated sidecar, not a public n8n
webhook. It opens on what needs you: Gmail writes to check first, then decisions,
with Approve, Close and Reopen buttons, the prepared reply, and a link to the
conversation in Gmail. It warns when the ticket store is locked, and
`GET /health` (authenticated) reports the same for monitoring.
See [SETUP.md](SETUP.md) for exact profile, labels, service credentials,
error-table schema and supervised acceptance checklist.

- Run `npm run demo` for the fictional no-network CLI demo, `npm run desk:demo` for the panel.
- Run `npm test` and `npm run test:integration` for local tests.
- Follow SETUP before connecting anything real. All workflows ship inactive.
- Existing videos are illustrative synthetic walkthroughs, not evidence of a real-mailbox pilot.

## What it costs

n8n Community Edition self-hosted has no licence fee for this. Running it locally
in Docker can genuinely be €0, but the machine has to be on for a schedule to
fire. n8n Cloud is not permanently free — check [n8n pricing](https://n8n.io/pricing/).
Classification and decisions are local and cost nothing; only the optional
extraction step would call a paid model.

## Safety properties, each covered by a test

- No send or reply operation exists in any generated workflow.
- Generated Code nodes parse, and carry no `require()` and no credentials.
- Every label the classifier can write is in the list `npm run labels` prints.
- The mailbox read is bounded by declared domains and an intake date.
- One configuration preflight protects both local tools and generated workflows.
- Duplicate domains, invalid regexes and unreachable decision rules fail before import.
- A counterparty outside the taxonomy throws instead of being written to Gmail.
- The optional raw-MIME helper sanitises crafted subjects before a direct Gmail API call.
- Every address in this repository is on a domain reserved for documentation.
- The schema, the prompt and this README cannot drift from the code's taxonomy.

## Limitations

- Gmail and n8n only. The libraries are plain JavaScript with no dependencies, so
  another mail provider is a matter of replacing the read and draft nodes.
- Keyword scoring is deliberately simple. It is meant to be read and corrected by
  the person who owns the inbox, not to be the best possible classifier.
- The panel requires authentication and CSRF checks. Basic authentication is only
  suitable on loopback; remote hosting requires TLS and deployment review.
- Uncertain Gmail writes stop for manual reconciliation, not automatic retry.
- Intake follows all result pages within the configured date/domain window.
  Keep that window narrow: full bodies are loaded, so a large backfill costs memory.
- The optional LLM extraction step is specified (`schemas/`, `prompts/`) but not
  wired into a workflow; the deterministic path is what ships.
- `lib/mime-draft.js` is an optional helper for a direct Gmail API adapter. The
  generated n8n workflows use the native Gmail Draft node and do not call it.

## Licence

MIT. See [LICENSE](LICENSE) and [CONTRIBUTING.md](CONTRIBUTING.md).
