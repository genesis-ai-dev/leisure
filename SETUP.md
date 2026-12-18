# Configure Leisure

You can [try the local sandbox](README.md#try-the-sandbox) with Node 24.
It needs no network, cloud resources or credentials.

The public checkout uses synthetic IDs and example service addresses.
It includes neither a hosted identity service nor a ticket database.
Use a private deployment checkout for your settings. Keep tokens, exports
and attachment caches outside the checkout.

## Set the project

This implementation expects one Linear team with the `AQU` issue prefix.
It recognizes the workflow states in [page.mjs](leisure/page.mjs).
Other issue prefixes require adapting the parsers, UI and tests together.

| Setting | Where to configure it |
| --- | --- |
| Linear team UUID | Set `TEAM` in [connector.mjs](leisure/connector.mjs). The snapshot validator imports the same value. |
| Upload workspace UUID | Set `uploadWorkspace` in [deployment.mjs](leisure/deployment.mjs). Only signed uploads from that workspace qualify for download. |
| Mirror and identity endpoints | Set `origin`, `auth` and `dashboardAuth` in [deployment.mjs](leisure/deployment.mjs). Use HTTPS. Keep the trailing slash on each identity base URL. |
| Dashboard origin, GitHub project and Linear slug | Set `site`, `repository` and `workspace` in [site.mjs](leisure/web/site.mjs). Anyone can read this file. Put only public values here. |
| Local storage | Set `LEISURE_HOME` to a private directory dedicated to this deployment. The default is `~/.local/share/leisure-example`. |

The release monitor expects calendar tags and annotated release commits.
The [release observer](leisure/cycle.mjs) reads the configured GitHub project
using Git and the GitHub CLI. It needs access to that project's history.

## Connect the services

1. Provision a dedicated D1 database and a private R2 bucket.
   Apply [schema.sql](leisure/schema.sql) to the empty database.
2. Update the [read API configuration](leisure/wrangler.jsonc) with your
   Worker name, database ID and name, bucket name and identity service.
   Keep this file valid JSON. The operator reads the `DB` and `FILES`
   bindings directly. Select the right Cloudflare account in your operator
   environment before any remote command.
3. To host a dashboard, update its [configuration](leisure/dash.wrangler.jsonc).
   Use the same database, your dashboard identity service and the hostname
   from `site`. Keep `run_worker_first` enabled.
4. Run the [local checks](README.md#develop-locally) against the example
   settings. Before deployment, run both Worker builds with your settings.

```sh
pnpm exec wrangler deploy -c leisure/wrangler.jsonc --dry-run
pnpm exec wrangler deploy -c leisure/dash.wrangler.jsonc --dry-run
```

## Decide who can read the archive

**Every reader can see all mirrored tickets.** The dashboard trusts
`DEV_IDENTITY` to enforce your reader policy on every session check.
The read API verifies account sessions through `IDENTITY` and checks D1
reader grants. Device sessions use a separate hashed grant.

For account sign-in, your identity services need three routes relative
to their configured base URLs.

| Route | Contract |
| --- | --- |
| `POST token` | Accept JSON with `username`, `password` and `migration_handshake`. Return a signed JWT in `access_token`. |
| `GET me` | Verify the bearer token and current access. Return a stable `id` and an `email` for authorized users. Deny revoked sessions. |
| `POST logout` | Revoke the bearer session. |

Use synthetic data to test anonymous, authorized and revoked sessions
on your deployment before you import tickets.
See [reader grants](leisure/README.md#read-access) and the
[operator guide](leisure/README.md#manual-refresh-from-linear).
