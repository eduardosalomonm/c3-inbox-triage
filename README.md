# Inbox triage for n8n

Deterministic triage for a shared mailbox. It sorts mail on two axes, opens a
ticket with a proposed decision, and prepares a reply as a **Gmail draft**.

**It never sends anything.** There is no send or reply operation anywhere in the
workflows, and a test fails the build if one appears.

## See it work in 30 seconds

No Gmail, no Docker, no n8n, no API key, no `npm install`. Node 18+ and:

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

Then run the tests, which need nothing either:

```bash
npm test
```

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

`Triage` is the default prefix; set `label_prefix` to change it. Create these
labels in Gmail before connecting the workflow — the classifier asks for them by
name, and a label that does not exist is a label that does not get applied.

## Configuration

The reusable base is combined with two private files copied from examples:

| File | Holds | In git |
|---|---|---|
| `config/base.generic.json` | Reusable half: counterparty and partner keywords | yes |
| `config/classification.rules.json` | Your businesses, contacts and shared/fallback names | no |
| `config/operations.json` | Mailbox, domain groups and decision rules | no |

```bash
cp config/profiles/example-store.json config/classification.rules.json
cp config/operations.example.json config/operations.json
npm run doctor
```

`lib/load-rules.js` merges the base under your profile: a key you define replaces
the base outright, and keys you omit come from the base. So a profile only needs
your businesses and contacts, never the whole taxonomy.

`npm run doctor` is a read-only preflight. It finds the two live files
automatically, validates them through the same interface used by the workflow
generator, and reports every problem together. It catches duplicate domains,
invalid email addresses and regexes, unknown categories or placeholders,
impossible dates, contradictory thresholds and rules that the Gmail intake query
can never reach. It does not start n8n, contact Gmail or change files.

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

## Running it against a real mailbox

1. `cp .env.example .env` and put a long random value in `N8N_ENCRYPTION_KEY`.
2. `docker compose up -d`, then open <http://localhost:5678> and create the owner
   account. The port is bound to loopback; do not expose it.
3. Create the Gmail labels listed above.
4. Run `npm run doctor`; correct every reported configuration problem.
5. `npm run build:workflows` to generate the workflows from *your* config.
6. Import the four files in `workflows/` and pick your Gmail credential in each
   Gmail node. Scopes: `gmail.modify` and `gmail.compose`. Not `gmail.send`.
7. Create two n8n Data Tables: `Triage Tickets` and `Triage Errors`.
8. Label ten harmless messages `Triage/Process` and run workflow 01 **manually**.
   Check the labels it applied before going further.
9. Run 02 manually, read every draft, and only then consider a schedule.

The workflows ship inactive on purpose. Nodes named `CONFIGURE · …` are the
handful of steps that need your own account and cannot be generated.

| Workflow | Does |
|---|---|
| `01-classify-and-label` | Reads `Triage/Process`, classifies, applies labels |
| `02-tickets-and-drafts` | Reads approved domains, decides, writes tickets and drafts |
| `03-errors-and-alerts` | Records failures; set it as the others' error workflow |
| `04-review-panel` | Local page at `/webhook/triage-review` to read and update tickets |

## What it costs

n8n Community Edition self-hosted has no licence fee for this. Running it locally
in Docker can genuinely be €0, but the machine has to be on for a schedule to
fire. n8n Cloud is not permanently free — check [n8n pricing](https://n8n.io/pricing/).
Classification and decisions are local and cost nothing; only the optional
extraction step would call a paid model.

## Safety properties, each covered by a test

- No send or reply operation exists in any generated workflow.
- Generated Code nodes parse, and carry no `require()` and no credentials.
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
- The review panel has no authentication and no CSRF protection. It is bound to
  loopback and is intended for a single local operator. Do not expose it.
- The optional LLM extraction step is specified (`schemas/`, `prompts/`) but not
  wired into a workflow; the deterministic path is what ships.
- `lib/mime-draft.js` is an optional helper for a direct Gmail API adapter. The
  generated n8n workflows use the native Gmail Draft node and do not call it.

## Licence

MIT. See [LICENSE](LICENSE) and [CONTRIBUTING.md](CONTRIBUTING.md).
