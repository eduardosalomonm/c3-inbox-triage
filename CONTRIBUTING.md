# Contributing

## Running everything

```bash
node scripts/demo.js   # see it work on the fictional inbox
npm run doctor         # read-only configuration preflight
npm test               # seven suites, no dependencies, no network
```

There is no dependency install or compile step and no `node_modules`. Node 18+ is
the only requirement; `build:workflows` only regenerates JSON artefacts.

## Before you open a pull request

`npm test` has to pass. It is not only correctness — three of the suites exist to
protect properties that are easy to break by accident:

- **`privacy.test.js`** — every email address in the repository must be on a
  domain reserved for documentation (`*.example`, `example.com/.net/.org`). If you
  add a fixture, invent an address on one of those. Never paste a real one.
- **`workflows.test.js`** — the committed workflows must match the current
  libraries. If you change `lib/`, run `npm run build:workflows` and commit the
  result. This suite also fails if a Gmail node gains a `send` or `reply`
  operation, which is the project's core promise.
- **`configuration.test.js`** — live configuration is loaded and validated through
  the same interface as the workflow generator. Add every new invariant here so a
  bad rule fails before it reaches n8n.
- **`taxonomy.test.js`** — `COUNTERPARTIES` in `lib/classifier.js` is the single
  source of truth. Adding a counterparty means updating the schema, the prompt and
  the label list in the README too. The test tells you exactly which one you
  missed.

## Two constraints that are not obvious

**The libraries must stay self-contained.** `lib/classifier.js` and
`lib/decision-engine.js` are injected verbatim into n8n Code nodes, and a Code
node cannot resolve `require()` for a local file. `extractAddress` is duplicated
between them on purpose. `lib/load-rules.js` does use `require`, and that is fine
because only the Node tools load it — it never travels to n8n.

**Workflows are generated, not hand-edited.** Edit `scripts/build-workflows.js`
and regenerate. A hand-edited n8n export is the easiest place in a project like
this to leak an address or an embedded credential id.

## Adding a decision rule

Rules live in `config/operations.json` and need no code. If you need a condition
the grammar does not support, add it to `ruleMatches` in `lib/decision-engine.js`
with a test in `tests/decision-engine.test.js` and a row in the README table.

Keep the bias: when a rule is uncertain, escalate. A message that reaches a human
costs a minute. A confident wrong reply to a supplier costs more.
