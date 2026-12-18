#!/usr/bin/env node
// One-command deployment orchestrator for Leisure on Cloudflare Workers + D1.
// Runs preflight checks, applies D1 schema migrations, and deploys the chosen Worker(s).
import { parseArgs } from "node:util"
import { configsFor, preflight, runCmd, wranglerBin } from "./deploy-check.mjs"
import { migrate } from "./deploy-migrate.mjs"

const help = `Usage: node scripts/deploy.mjs [options]

Run preflight checks, migrate D1 schema, and deploy Leisure Worker(s).

Options:
  --target <dash|api|all>  Deploy dashboard, read API, or both (default: dash)
  --dry-run                Preview checks, migration, and Worker bundle(s) without deploying
  --skip-checks            Skip preflight placeholder/auth/lint checks
  --skip-migrate           Skip applying leisure/schema.sql to remote D1
  --allow-example          Allow placeholder configs (useful with --dry-run)
  --db <name>              Override D1 database name for migration
  -h, --help               Show this help message

Examples:
  pnpm deploy:dash                  Migrate D1 and deploy the dashboard Worker
  pnpm deploy:all                   Migrate D1 and deploy both API and dashboard Workers
  pnpm deploy:dash --dry-run        Preview without changing Cloudflare resources`

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter(arg => arg !== "--"),
    options: {
      target: { type: "string", default: "dash" },
      "dry-run": { type: "boolean", default: false },
      "skip-checks": { type: "boolean", default: false },
      "skip-migrate": { type: "boolean", default: false },
      "allow-example": { type: "boolean", default: false },
      db: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    console.log(help)
    return
  }

  const target = values.target
  const dryRun = values["dry-run"]
  const allowExample = values["allow-example"]
  const configs = configsFor(target)

  if (!values["skip-checks"]) {
    preflight({
      target,
      allowExample: allowExample || dryRun,
      skipAuth: dryRun,
    })
  }

  if (!values["skip-migrate"]) {
    migrate({
      config: configs.at(-1),
      dbName: values.db,
      dryRun,
      allowExample: allowExample || dryRun,
    })
  }

  if (!dryRun || values["skip-checks"]) {
    for (const config of configs) {
      const args = ["deploy", "-c", config, ...(dryRun ? ["--dry-run"] : [])]
      console.log(`\n${dryRun ? "[dry-run] Bundling" : "Deploying"} ${config}...`)
      runCmd(wranglerBin(), args)
    }
  }

  console.log(dryRun
    ? `\nDry run complete for target "${target}". No remote changes were made.\n`
    : `\nDeployment complete for target "${target}".\n`)
}

try {
  main()
} catch (err) {
  console.error(`\nDeploy failed: ${err.message}`)
  process.exitCode = 1
}
