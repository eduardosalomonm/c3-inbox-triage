# Inbox Desk — local installation and recovery

This is a self-hosted, single-operator app plus inactive n8n workflows. The demo
uses fictional data. A successful import is not proof of a Gmail integration.

## 1. Private configuration

Use Node 24 LTS (tested locally on Node 26 as well). Copy the examples as described
in README. Do not commit `.env`, live JSON profiles, generated workflows built
with live data, or the persistent ledger volume.

Create a **separate random 64-hex-character key** for each environment setting:

```sh
openssl rand -hex 32
```

Set `N8N_ENCRYPTION_KEY` and `INBOX_DESK_KEY` in your private `.env`; replace both
example placeholders. Keys must differ. Never paste keys in workflows or screenshots.

In `config/operations.json`, add a `gmail_label_ids` object mapping **every** label
name produced by your profile plus `Triage/Done` to the actual Gmail label ID.
Example shape (IDs below are deliberately unusable placeholders):

```json
{"gmail_label_ids":{"Triage/Done":"Label_REPLACE","Triage/Status/Review":"Label_REPLACE"}}
```

Create the Gmail labels, then copy their IDs from Gmail/n8n's label selector.
Workflow 01 rejects missing mappings before applying any labels. It applies all
classification labels, then marks Done only after that request succeeds. Repeating
Add Label is safe. `Triage` is a compatibility namespace, not the public app name.

## 2. Start a separate installation

Do not import over an existing private n8n environment. Use a separate checkout,
compose project and unused local ports. This command creates new project-scoped
volumes (it does not use the old private runtime):

```sh
docker compose -p inbox-desk-public up --build -d
```

If localhost 5678/8787 is in use, change the host-side port mapping before starting.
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

If anything stops after reservation, the panel shows **reserved-uncertain**.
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
