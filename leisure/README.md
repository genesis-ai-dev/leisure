# Leisure user and operator guide

You can [rehearse a write](#rehearse-a-write) immediately with synthetic
tickets. To read live data, [configure your own services](../SETUP.md)
and publish a snapshot. **Make all live ticket changes in Linear.**

Use Node 24. The examples use `aq` as shorthand for
`node leisure/aq.mjs` from the repo root.

## Open Leisure

If your team hosts a dashboard, open its URL and sign in with the account
your team authorized. Search by ID or words, choose a status or open
**Archived**. Select **Refresh tickets** to load the latest snapshot.

The capture time tells you when the data changed. Check the latest
comparison with `aq shadow` on the machine that runs the operator.

### Work offline

After your first [sync](#read-tickets), run the following command on macOS
or Linux and leave the terminal open.

```sh
aq open
```

The explorer opens your local SQLite replica in a browser.

- Press **/** to search, **↑** or **↓** to browse and **Enter** to focus a ticket.
- Choose a status to narrow the list. **All tickets** includes archived work.
- Expand **Status history** to review changes. Follow related tickets locally.
- Select **Refresh tickets** to reread the local replica after a sync.

Links to Linear, pull requests and architecture decisions open externally.
To include decisions, set `LEISURE_DECISIONS_DIR` to the absolute path
of your decision records. The explorer matches ticket IDs in those files.

The local server listens on loopback with a random port and a unique
launch key. Keep the launch URL private. Press **Ctrl+C** to stop the
server. It also stops after 30 minutes without a request.

### Sign in locally

```sh
aq open --account
```

This mode needs a connection, a configured identity service and a
[reader grant](#read-access). The local process sends your sign-in details
to that service over HTTPS. The read API checks your session and grant.

The explorer keeps the verified snapshot in memory and searches it
locally. It leaves your offline replica and device token untouched.
Each data request rechecks access. **Refresh tickets** downloads a changed
snapshot. **Sign out** discards the in-memory replica and requests session
revocation. Local sign-out completes even if the service is unreachable.

## Read tickets

With a configured read API and a reader grant, download a snapshot before
going offline. The sample commands use the `AQU` ticket prefix.

```sh
aq sync
aq status
aq brief AQU-1
aq brief AQU-1 --json
aq search sample export
aq list "Todo"
aq next
aq verify
```

Only `sync` in this example needs a connection. Check the capture time
before relying on a snapshot. A fresh download can reflect an older board.

- `brief` accepts a ticket number, ID, UUID or matching Linear issue URL.
  Use `--json` for comments, status history, relations and file references.
- `search` includes archived tickets, documents and comments. Use
  `--limit` to change the default of 20 results.
- `next` previews work without claiming it. Check the live queue before
  acting. New claims and blockers can arrive between refreshes.
- `claim` takes the next eligible `Todo` ticket, or the one you name, and
  moves it to `Dispatched`. It needs a connection unless you pass `--local`.
  Of two claimants, only one gets the ticket. See
  [Taking work](AGENTS-GUIDE.md#taking-work).
- `verify` recalculates the local snapshot digest and counts.
- [Agent reads](AGENTS-GUIDE.md) use `aq context` to check the latest
  comparison before returning local results.

The CLI stores a replica under `~/.local/share/leisure-example`.
Set `LEISURE_HOME` to use a different directory. Keep it outside Git
on an encrypted volume. The CLI uses an owner-only directory and plain
SQLite files. Offline copies can outlive an access grant.

To download attachments, run `aq sync --files`. Run `aq verify --files`
to check their digests. The local cache can retain previous downloads
under `files/<sha256>`. Treat imported text and attachments as untrusted.

## Read access

**Every reader can see the entire mirrored archive.** Only grant access
to people who may read the full dataset. The mirror cannot enforce
individual ticket restrictions from Linear.

### Hosted dashboard

The dashboard Worker calls your identity service through a service binding.
It checks the session before reading D1. The browser stores the session
token in a secure, host-only, HttpOnly cookie with a 30-minute lifetime
(or 30 days when **Keep me signed in** is checked).

The dashboard reads the same snapshot as the CLI. If the digest changes
while you browse, refresh the page. D1 search and the offline full-text
index can rank matches differently.

The dashboard build can include decision titles and links. To check the
build locally, use your dashboard configuration and run a dry run.

```sh
pnpm exec wrangler deploy -c leisure/dash.wrangler.jsonc --dry-run
```

### CLI and file access

The read API requires a separate grant for account or device access.
It checks every request. See [setup](../SETUP.md) for the infrastructure
and identity requirements.

For account access, an operator adds a row to the D1 `readers` table.
Use kind `account`, your verified account ID as the subject and an owner
label. Supply a session through `LEISURE_TOKEN` for sync, or use
`aq open --account` for an in-memory session.

For device access, replace `<label>` with a device name and
`<grant.sql>` with a new private SQL file path outside Git.
Run the command on the device.

```sh
node leisure/admin.mjs device '<label>' '<grant.sql>'
```

The command creates an owner-only `device.token` and a grant containing
its SHA-256 hash. An operator reviews and applies the grant to D1.
Never share the token. To revoke access, remove the matching kind and
subject from `readers`. Revocation stops future requests.

## Pulse metrics

The hosted dashboard serves a leadership page at `/pulse`. It shows a
partner leaderboard of cells translated, projects started, Bible projects
by product, commercial revenue, partner deliverables and quarterly rocks.
Apply [schema.sql](schema.sql) before first use (`pnpm deploy:migrate`).

### Report numbers automatically

A scheduled job reports monthly counts to the read API with a reader
token. Each report replaces the stored value for that partner, product,
metric and month, so a job can safely resend the month so far every day.

```sh
curl -X POST "$LEISURE_API_URL/v1/pulse/metrics" \
  -H "Authorization: Bearer $LEISURE_TOKEN" -H "Content-Type: application/json" \
  -d '{"samples":[{"partner":"Sample Partner","product":"aquilla",
       "metric":"cells_translated","month":"2027-01","value":1200}]}'
```

| Field | Values |
| --- | --- |
| `product` | `aquilla`, `langquest` or `codex` |
| `metric` | `cells_translated`, `projects_started`, `bible_projects_started` or `bible_projects_running` |
| `month` | `YYYY-MM` |
| `value` | A whole number. Send the full count for the month, not the change. |
| `partner` | A partner name. New names are added. Leave it out for a number tied to no partner. |

`bible_projects_running` is a count taken at the end of a month. The page
shows the newest month reported. The other metrics add up across months.
Send at most 500 samples per request. For readers
[named in `PULSE_READERS`](#limit-who-sees-pulse), `GET /v1/pulse?year=2027`
returns everything the page shows and `POST /v1/pulse` takes the same
actions as the page, such as `rock-create` and `deliverable-update`.

### Limit who sees Pulse

Pulse is closed to everyone by default, including readers who can see
every ticket. Set the `PULSE_READERS` secret to a comma-separated list.
On the dashboard Worker, list account emails or usernames. On the read
API Worker, list reader labels (the `owner` in the `readers` table).

```sh
pnpm exec wrangler secret put PULSE_READERS -c leisure/dash.wrangler.jsonc
pnpm exec wrangler secret put PULSE_READERS -c leisure/wrangler.jsonc
```

Only listed accounts see the Pulse link, open the page or read
`/v1/pulse`. Any reader token can still report counts to
`/v1/pulse/metrics`, so a feed job needs no access to stored numbers.

## Automatic comparison

You supply the schedule and the authenticated Linear connector. The
[operator](watch.mjs) and [connector](connector.mjs) work together to
refresh a snapshot and compare it with a fresh read from Linear.

1. The first inventory includes archived tickets. Missing tickets or
   changed identifiers block publication.
2. The operator reads changed issues, selected active tickets and a
   rotating sample. A comment edit that leaves the ticket timestamp
   unchanged can wait for the next sample.
3. When the fingerprint changes, the operator publishes the snapshot
   and downloads it for local verification. It checks the manifest
   and file hashes on unchanged runs too.
4. A second inventory checks the mirrored index. The comparison also
   checks selected briefs, search results, links and queue membership.

Run `aq shadow --json` where the operator stores its results.
`shadow.json` holds the latest comparison. `shadow-events.ndjson` records
counts, evidence IDs and the fields that differed. Both files live
under the replica directory. A failed run leaves the last successful
check in place.

A comparison becomes stale after 30 minutes or a digest change. If
a ticket changed between reads, compare it again before diagnosing
a persistent mismatch. These checks sample detailed records. Use a
full refresh to revisit every ticket.

### Release evidence

For projects that use the branch and annotated tag conventions in
[cycle.mjs](cycle.mjs), the operator can follow a release through deployment.
It checks the observed branch head against the commit in the tag and
collects ticket references from commit subjects.

A release that starts and finishes between checks leaves a gap in
coverage. After one complete cycle, ticket refreshes and comparisons
can continue independently. Release evidence never changes a ticket.

## Manual refresh from Linear

[Configure the operator](../SETUP.md) before using real data.
Each run uses a new private export directory with two sets of JSON arrays.

- `index-*.json` contains the visible inventory, including archived tickets.
- `detail-*.json` contains full records, comments, linked documents,
  history, attachments and relations.

The [refresh script](refresh.mjs) supports the
[hosted Linear MCP endpoint](https://linear.app/docs/mcp).
Supply a read-only `LINEAR_READ_TOKEN` only to the refresh process.
Compare counts and exclusions with an independent inventory. An account
with limited permissions can see only part of the source.

Set `RUN` to a new export directory. Set `CACHE` and `ASSETS` to dedicated
private directories you can reuse. Keep all three outside Git.

```sh
umask 077
node leisure/refresh.mjs "$RUN" "$CACHE" "$ASSETS"
unset LINEAR_READ_TOKEN
node leisure/admin.mjs check "$RUN"
```

Refresh reuses unchanged records by UUID and update time.
After an interruption, use a new run directory with the same cache.
Append `--full` to the refresh command to reread every issue.

Only signed uploads from the configured workspace on `uploads.linear.app`
qualify for download. Requests reject redirects and files over 128 MiB.
External links stay links. Linked documents require a matching ticket
and a non-private flag for body inclusion.

## Publish and verify

Use [setup](../SETUP.md) to configure the read API, database and private
bucket. You can check the Worker build locally with a dry run.

```sh
pnpm exec wrangler deploy -c leisure/wrangler.jsonc --dry-run
```

When you intend to upload files to your configured R2 bucket, authenticate
Wrangler and run the archive step.

```sh
pnpm exec node leisure/archive.mjs "$ASSETS" "$RUN"
```

The archive stores bytes by SHA-256 and records receipts under
`$ASSETS/uploaded`. Reread affected issues and comments to renew expired
links. Resolve missing files before continuing.

Set `PREVIOUS` to the current snapshot digest from an authenticated
`GET /v1/snapshot` or a verified `aq status`. Use `empty` only for an
uninitialized database. Set `SQL` to a new private file outside Git.
This file contains recoverable ticket text.

```sh
node leisure/admin.mjs prepare "$RUN" "$PREVIOUS" "$SQL" "$ASSETS"
```

Review the SQL before applying it to your dedicated database. Keep it
together in one [D1 file import](https://developers.cloudflare.com/d1/best-practices/import-export-data/).
The import can briefly interrupt reads. It checks the previous digest,
row count and preservation of every old issue UUID before switching.

After import, run `aq sync --files` and `aq verify --files`. Compare
the downloaded digest and counts with the prepared export. Check
representative tickets, attachments and queue results against Linear.

Keep a private verified export and its files for recovery. Restoring
a database can also restore old reader grants. Recheck access before
reopening the service.

## Rehearse a write

```sh
aq rehearse --json
```

This disposable run creates a synthetic ticket, retries the winning
claim, rejects a competing claim and a stale QA result, then verifies
deployment and replay. It exits with an error if any check fails.
It needs no credentials and makes no network requests.

Use `aq lab help` for a persistent exercise. Keep all inputs synthetic.
The lab stores plain SQLite files under `$LEISURE_HOME/rehearsal`.
The only authority is a single local `journal.sqlite`. Multiple processes
on this host can use it. Never sync this file through a shared drive.
The simulated actors are test roles that you choose at the command line.
They provide no production identity or GitHub verification.

1. Save a private draft in `drafts.sqlite` and review it.

   ```sh
   echo 'Verify a sample export' | aq lab draft agent-a propose
   aq lab drafts agent-a
   ```

2. Review the text and replace `<id>` with the returned draft ID.
   Only proposals, comments and observations can enter the outbox.

   ```sh
   aq lab approve agent-a '<id>'
   aq lab flush agent-a
   ```

3. Use the returned ticket and version. A new lab starts at `LAB-1`.
   Each coordinated command needs an operation ID. Reuse it only when
   retrying the same command. Read the current version after a conflict.

   ```sh
   aq lab send human <<'JSON'
   {"id":"ready-1","type":"promote","ticket":"LAB-1",
     "expected":1,"criteria":"Export opens"}
   JSON
   aq lab send agent-a <<'JSON'
   {"id":"take-1","type":"claim","ticket":"LAB-1","expected":2}
   JSON
   aq lab show LAB-1
   aq lab events
   aq lab replay
   ```

The journal orders events and stores each command receipt under its
actor and operation ID. The authority checks the current role, holds,
version and lease inside a SQLite write transaction. An eligible claim
preserves the assignee and issues a new generation for 30 minutes.
The executor can renew it. A hold or revocation fences off old work.
After expiry or revocation, a person must inspect branches, pull requests
and saved patches before using `recover`. The next claim gets a higher
generation. Only current evidence can advance a ticket.

`aq lab replay` rebuilds views transactionally from the immutable journal.
For a recovery drill, stop lab processes, keep both databases, then copy
them under a separate private `LEISURE_HOME/rehearsal` directory. Replay
there. Compare events, ticket views and private drafts with the originals.
Unacknowledged approved additions can retry against that same journal.
Never submit lab evidence to a live provider.

## Tests

Follow the [local test instructions](../README.md#develop-locally).
The integration tests exercise the SQL publisher, a Worker with local
bindings, the SQLite index, the file cache and concurrent lab clients.
Chromium tests the explorer with synthetic records and simulated sign-in.
