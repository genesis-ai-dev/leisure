# Leisure

Leisure is a self-hosted ticket tracker (`AQU-###`) with a web dashboard,
shared Cloudflare D1 HTTP API, MCP server, and offline SQLite CLI.

**Leisure handles all live ticket creation, edits, comments, and workflow
transitions** via the hosted dashboard (`https://dash.aquilla.app`), the
authenticated Worker API, the MCP server (`leisure/mcp.mjs`), and the `aq` CLI.
You can also practice claims, conflicts and retries in a separate local sandbox
with synthetic data.

## Try the sandbox

Use Node 24 with built-in SQLite. Run these commands from the repo root.
You can run the rehearsal without installing dependencies or signing in.

```sh
node leisure/aq.mjs --help
node leisure/aq.mjs rehearse --json
```

The rehearsal creates a ticket, simulates two agents competing for it
and checks that replay produces the same result. For a persistent example,
[try the local lab](leisure/README.md#rehearse-a-write).

## Connect your own team

This repository includes source code and synthetic fixtures. You supply
the services, permissions and data for your own deployment.

- [Configure Leisure](SETUP.md) before connecting to live resources.
- [Open the explorer](leisure/README.md#open-leisure) or
  [search from the CLI](leisure/README.md#read-tickets).
- [Use Leisure with an agent](leisure/AGENTS-GUIDE.md).
- [Compare a snapshot with Linear](leisure/README.md#automatic-comparison).

Keep ticket exports, uploads, credentials and local databases outside Git.
Each authorized reader can access the entire mirrored archive.

## Develop locally

Install pnpm 10.19.0 and run the checks from the repo root. The browser
test uses local fixtures and simulated sign-in.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm lint
pnpm test
pnpm test:browser
```

## Find the code

| Component | What it does |
| --- | --- |
| [CLI](leisure/aq.mjs) | Downloads, verifies and queries a local SQLite replica. |
| [Explorer](leisure/explorer.mjs) | Serves the [browser UI](leisure/web) on your machine. |
| [Dashboard](leisure/dash.mjs) | Serves the same UI from a Cloudflare Worker. |
| [Pulse](leisure/pulse.mjs) | Tracks partner metrics, revenue, deliverables and rocks. See the [guide](leisure/README.md#pulse-metrics). |
| [Read API](leisure/worker.mjs) | Serves snapshots and private uploads to authorized readers. |
| [Operator](leisure/watch.mjs) | Refreshes the mirror and compares it with Linear. |
| [Lab](leisure/lab.mjs) | Exercises offline drafts and a local event journal. |

Both Workers read the same D1 snapshot. The operator runs separately.
