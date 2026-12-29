#!/usr/bin/env node
// Applies leisure/schema.sql to the configured Cloudflare D1 database
// (all statements use CREATE TABLE/INDEX IF NOT EXISTS) and verifies tables.
import { join } from "node:path"
import { parseArgs } from "node:util"
import { ROOT, parseJsonc, runCmd, wranglerBin } from "./deploy-check.mjs"

const EXPECTED_TABLES = [
  "readers",
  "tickets",
  "uploads",
  "current_snapshot",
  "cycles",
  "folders",
  "tags",
  "ticket_cycles",
  "ticket_folders",
  "ticket_tags",
  "local_tickets",
  "statuses",
  "people",
  "cluster_meta",
  "clusters",
  "ticket_clusters",
  "ticket_attachments",
]

export function resolveDatabase(configPath, overrideName) {
  const config = parseJsonc(join(ROOT, configPath))
  const entry = config.d1_databases?.find(d => d.binding === "DB") ?? config.d1_databases?.[0]
  const name = overrideName || entry?.database_name
  if (!name) throw new Error(`No D1 database configured in ${configPath}`)
  return { name, id: entry?.database_id }
}

export function migrate({
  config = "leisure/dash.wrangler.jsonc",
  dbName,
  local = false,
  dryRun = false,
  allowExample = false,
} = {}) {
  const db = resolveDatabase(config, dbName)
  const isExample = db.name === "leisure-example" || db.id === "00000000-0000-4000-8000-000000000003"
  if (!local && isExample && !allowExample) {
    throw new Error(
      `Refusing to migrate placeholder D1 database "${db.name}". ` +
      `Update ${config} with your real D1 database_name/database_id (or pass --local / --dry-run).`,
    )
  }

  const modeFlag = local ? "--local" : "--remote"
  const execArgs = [
    "d1", "execute", db.name, modeFlag,
    "-c", config,
    "--file", "leisure/schema.sql",
    ...(local ? [] : ["--yes"]),
  ]

  console.log(`\nD1 schema migration (${local ? "local" : "remote"}):`)
  console.log(`  Database : ${db.name}`)
  console.log(`  Config   : ${config}`)
  console.log(`  Schema   : leisure/schema.sql`)
  console.log(`  Tables   : ${EXPECTED_TABLES.join(", ")}`)

  if (dryRun) {
    console.log(`\n[dry-run] Would run:\n  wrangler ${execArgs.join(" ")}\n`)
    return
  }

  console.log("\nApplying leisure/schema.sql...")
  runCmd(wranglerBin(), execArgs)

  // Migrate legacy clusters.top_project column to top_folder if present.
  const clusterColsOut = runCmd(wranglerBin(), [
    "d1", "execute", db.name, modeFlag,
    "-c", config,
    "--command", "PRAGMA table_info(clusters);",
    "--json",
  ], { capture: true })
  const clusterCols = new Set((JSON.parse(clusterColsOut)?.[0]?.results ?? []).map(r => r.name))
  if (clusterCols.has("top_project") && !clusterCols.has("top_folder")) {
    console.log("\nRenaming clusters.top_project -> top_folder...")
    runCmd(wranglerBin(), [
      "d1", "execute", db.name, modeFlag,
      "-c", config,
      "--command", "ALTER TABLE clusters RENAME COLUMN top_project TO top_folder;",
      ...(local ? [] : ["--yes"]),
    ])
  }

  console.log("\nVerifying tables in D1...")
  const verifyArgs = [
    "d1", "execute", db.name, modeFlag,
    "-c", config,
    "--command", "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;",
    "--json",
  ]
  const output = runCmd(wranglerBin(), verifyArgs, { capture: true })
  const parsed = JSON.parse(output)
  const rows = parsed?.[0]?.results ?? []
  const present = new Set(rows.map(row => row.name))
  const missing = EXPECTED_TABLES.filter(table => !present.has(table))
  if (missing.length) {
    throw new Error(`Migration incomplete — missing table(s): ${missing.join(", ")}`)
  }
  console.log(`[OK] Verified all ${EXPECTED_TABLES.length} tables in ${db.name}.\n`)
}

const help = `Usage: node scripts/deploy-migrate.mjs [options]

Apply leisure/schema.sql safely to the configured D1 database (non-destructive).

Options:
  --config <path>   Wrangler config to read DB binding from (default: leisure/dash.wrangler.jsonc)
  --db <name>       Override D1 database name
  --local           Apply to local Wrangler D1 state instead of --remote
  --dry-run         Print the migration command without executing it
  --allow-example   Allow running against the placeholder leisure-example database name
  -h, --help        Show this help message`

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2).filter(arg => arg !== "--"),
      options: {
        config: { type: "string", default: "leisure/dash.wrangler.jsonc" },
        db: { type: "string" },
        local: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        "allow-example": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    })
    if (values.help) {
      console.log(help)
    } else {
      migrate({
        config: values.config,
        dbName: values.db,
        local: values.local,
        dryRun: values["dry-run"],
        allowExample: values["allow-example"],
      })
    }
  } catch (err) {
    console.error(`\nError: ${err.message}`)
    process.exitCode = 1
  }
}
