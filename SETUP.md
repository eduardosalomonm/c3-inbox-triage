# Inbox Desk — local installation and recovery

This is a self-hosted, single-operator app plus inactive n8n workflows. The demo
uses fictional data. A successful import is not proof of a Gmail integration.

## 1. Private configuration

Use Node 24 LTS (tested locally on Node 26 as well). Do not commit `.env`, live
JSON profiles, generated workflows built with live data, or the persistent ledger
volume; `.gitignore` already excludes them and `npm test` fails if one is tracked.

```sh
npm run setup
```

This creates `config/classification.rules.json`, `config/operations.json` and
`.env` from their examples, with a **separate random 64-hex-character key** for
`N8N_ENCRYPTION_KEY` and `INBOX_DESK_KEY` (`.env` is written with mode 600). It
never overwrites an existing file, so running it again is safe. To create keys
yourself instead, use `openssl rand -hex 32` once per key; they must differ.
Never paste keys in workflows or screenshots.

Edit the two JSON files, then run `npm run doctor` until it reports no problems.

### Gmail labels and their IDs

```sh
npm run labels
```

It prints every label your configuration can apply (plus `Triage/Process`, which
you apply by hand) and a ready-to-fill `gmail_label_ids` snippet for
`config/operations.json`. Create the labels in Gmail, copy each ID (they look like
`Label_123`) from the label picker of an n8n Gmail node, and paste them in.
`doctor` rejects placeholder IDs and warns about labels still missing an ID.

Workflow 01 rejects missing mappings before applying any labels and names the
missing ones in the error. It applies all classification labels, then marks Done
only after that request succeeds. Repeating Add Label is safe. `Triage` is a
compatibility namespace, not the public app name.

## 2. Start a separate installation

Do not import over an existing private n8n environment. Use a separate checkout,
compose project and unused local ports. This command creates new project-scoped
volumes (it does not use the old private runtime):

```sh
docker compose -p inbox-desk-public up --build -d
```

If localhost 5678/8787 is in use, change the host-side port mapping before starting.
Outside Docker, `npm run desk` reads `INBOX_DESK_PORT` (default 8787) and refuses to
start without a real `INBOX_DESK_KEY`. To look at the panel before any of this,
`npm run desk:demo` serves fictional tickets on port 8788 with a one-off password.
The panel is at `http://127.0.0.1:8787`, username **inboxdesk**, password your
`INBOX_DESK_KEY`. Basic authentication over plain HTTP is acceptable **only on
loopback**. Do not tunnel or expose it to the Internet. Remote hosting needs TLS
and a separate security/deployment review. The Docker-internal endpoint is
`http://inbox-desk:8787`; it is also authenticated and is not a public service.

The app runs as an unprivileged user with a read-only root filesystem. Its named
volume contains private tickets, reply text and reconciliation metadata. Back it
up encrypted; never include it in a release. A lost ledger destroys duplicate
protection: never reconnect the same inbox after emptying/restoring old state
without a reconciliation plan.

## 3. Import and credentials

1. Run `npm run doctor`, then `npm run build:workflows` with your private profile.
2. Import all four workflow JSON files into the new n8n. Keep them inactive.
3. Select your Gmail OAuth credential for **every** Gmail node. The app only uses
   reads, Add Label and Draft Create. OAuth permissions themselves can be broader
   than those operations; do not claim a permission-level guarantee of no sends.
4. Create a Header Auth credential: name `X-Inbox-Desk-Key`, value your private key.
   Select it in `Reserve durable ticket` and `Confirm durable draft`.
5. Configure workflow 03 as the error workflow for 01 and 02. Create the error
   Data Table below and select its actual ID in `Record error`. Error content can
   be sensitive; keep n8n execution retention limited.
6. Workflow 04 is only a pointer to the authenticated sidecar, not a webhook or
   another ticket database. The old unprotected review endpoints are not shipped.

### Error table schema

Create `Triage Errors` with columns:

| Type | Columns |
|---|---|
| string | error_key, workflow_name, execution_id, execution_url, last_node, message, status |
| date | occurred_at |
| boolean | acknowledged |

Ticket storage is managed by the sidecar automatically in `tickets.json`; do not
create a duplicate Tickets Data Table. Each record stores the decision fields,
stable message key, reservation, delivery state, draft ID and review status.

## 4. Delivery safety and recovery

Before calling Gmail, workflow 02 writes a durable reservation. Only the first
claim returns `create_draft: true`. After Gmail returns a draft ID, the workflow
confirms that ID. Repeated claims never recreate a completed/reserved draft.

If anything stops after reservation, the panel puts the ticket under **Check
Gmail**, above everything else, and shows a banner with the count.
This intentionally includes the case where Gmail created a draft but the response
was lost. Stop/wait for all workflow executions before reconciling. Inspect Gmail:

- Existing draft found: enter its ID and confirm it exists; the ticket completes.
- No draft exists and no execution can still create it: explicitly confirm no
  draft; one later claim is permitted. Never make this decision from a timeout alone.

This is fail-closed recovery, **not an exactly-once distributed transaction**.
Do not enable retry-on-fail for Draft Create or edit generated graphs to bypass
the reservation. A crash while writing the ledger can leave `writer.lock`. Stop
the sidecar, confirm no writer is running, back up the volume and inspect state
before manually removing that exact empty lock directory. Never expire locks by time.
The panel shows a red banner while `writer.lock` exists, and the sidecar prints a
warning at start-up.

For monitoring, `GET /health` with the `X-Inbox-Desk-Key` header returns
`{"ok", "locked", "needs_gmail_check", "to_decide"}`; `ok` is false while the
store is locked or a Gmail write awaits a check.

## 5. Supervised acceptance, before schedules

- Authorize ten harmless messages, create labels, check workflow 01 classifications.
- Run 02, compare decisions and drafts in Gmail with the panel. No sends occur.
- Run again: one ticket and at most one draft per message.
- Simulate a stopped execution in this test-only setup; reconcile it in the panel.
- Intake follows all Gmail pages within your date/domain filter, avoiding a
  permanently repeated top-25 batch. Completed tickets are deduplicated by the
  ledger. Use a narrow recent date window for the pilot: full email bodies use
  memory, and a large historical backfill should be split into deliberate windows.
- Only consider the five-hour schedule after these checks. No real pilot or
  unattended backlog processing has been certified by local tests.

## Local verification

```sh
npm test
npm run test:integration
npm run doctor
```

Integration tests bind a temporary loopback port and use synthetic fixtures. They
cover the real HTTP server/ledger and mocked external delivery boundaries, not a
live Gmail account or n8n Cloud. Local panel actions never send mail.

For the offline n8n graph smoke test, mount only the sanitized checkout read-only
into an ephemeral container with no external network and no Gmail credentials:

```sh
docker run --rm --network none --entrypoint node \
  -e INBOX_DESK_ISOLATED_TEST=yes \
  -v "$PWD:/app:ro" docker.n8n.io/n8nio/n8n:2.37.7 /app/tests/n8n-smoke.js
```

It executes the generated operational graph twice with a real authenticated
ledger, replacing Gmail's network boundary with a synthetic local fixture.

## Runtime references checked 2026-09-05

- [Official Node download](https://nodejs.org/en/download): Node 24.20.0 LTS.
- [Official n8n advisory](https://github.com/n8n-io/n8n/security/advisories/GHSA-679f-58pq-4v2c): fix includes 2.37.7; compose is pinned to that release rather than the older 2.34.6.
- [Official Gmail node definition](https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/nodes/Google/Gmail/v2/MessageDescription.ts): Add Label operation naming checked. This is not a full vulnerability scan of container layers.
