#!/usr/bin/env node
// Preflight checks for deploying Leisure to Cloudflare Workers + D1.
// Verifies placeholder config values were replaced, checks Wrangler auth,
// runs lint, and dry-runs the Worker bundle(s).
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

export const ROOT = resolve(import.meta.dirname, "..")

const PLACEHOLDER_CHECKS = [
  {
    file: "leisure/connector.mjs",
    patterns: ["00000000-0000-4000-8000-000000000001"],
    hint: "Set your Linear team UUID (TEAM)",
  },
  {
    file: "leisure/deployment.mjs",
    patterns: ["example.invalid", "00000000-0000-4000-8000-000000000002"],
    hint: "Set origin, auth, dashboardAuth, and uploadWorkspace",
  },
  {
    file: "leisure/web/site.mjs",
    patterns: ["example.invalid", "example-org/example-project", "example-workspace"],
    hint: "Set site, repository, and workspace",
  },
  {
    file: "leisure/wrangler.jsonc",
    patterns: ["leisure-example", "00000000-0000-4000-8000-000000000003", "example-identity"],
    hint: "Set Worker name, D1 database_name/database_id, R2 bucket_name, and IDENTITY service",
    targets: ["api", "all"],
  },
  {
    file: "leisure/dash.wrangler.jsonc",
    patterns: [
      "leisure-example", "00000000-0000-4000-8000-000000000003",
      "example-dev-identity", "example.invalid",
    ],
    hint: "Set Worker name, D1 database_name/database_id, DEV_IDENTITY service, and route pattern",
    targets: ["dash", "all"],
  },
]

export function parseJsonc(filePath) {
  const raw = readFileSync(filePath, "utf8")
  const stripped = raw
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
  return JSON.parse(stripped)
}

export function wranglerBin() {
  return join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "wrangler.cmd" : "wrangler")
}

export function runCmd(cmd, args, { capture = false, env = {} } = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    env: { ...process.env, ...env },
  })
}

export function findPlaceholders(target = "all") {
  const issues = []
  for (const check of PLACEHOLDER_CHECKS) {
    if (check.targets && !check.targets.includes(target)) continue
    const text = readFileSync(join(ROOT, check.file), "utf8")
    const found = check.patterns.filter(pattern => text.includes(pattern))
    if (found.length) {
      issues.push({ file: check.file, found, hint: check.hint })
    }
  }
  return issues
}

export function configsFor(target) {
  if (target === "dash") return ["leisure/dash.wrangler.jsonc"]
  if (target === "api") return ["leisure/wrangler.jsonc"]
  if (target === "all") return ["leisure/wrangler.jsonc", "leisure/dash.wrangler.jsonc"]
  throw new Error(`Invalid --target "${target}". Use dash, api, or all.`)
}

export function preflight({ target = "all", allowExample = false, skipAuth = false, skipLint = false } = {}) {
  const configs = configsFor(target)
  let failed = false

  console.log(`\nChecking Leisure deployment readiness (target: ${target})...\n`)

  const placeholders = findPlaceholders(target)
  if (placeholders.length) {
    const label = allowExample ? "WARN" : "FAIL"
    console.log(`[${label}] Placeholder settings detected:`)
    for (const item of placeholders) {
      console.log(`  - ${item.file}: ${item.hint}`)
      console.log(`    matched: ${item.found.join(", ")}`)
    }
    if (!allowExample) {
      console.log("  Update these files per SETUP.md (or pass --allow-example to preview builds).\n")
      failed = true
    } else {
      console.log()
    }
  } else {
    console.log("[OK] Deployment configuration has no example placeholders.")
  }

  if (!skipAuth) {
    try {
      const out = runCmd(wranglerBin(), ["whoami"], { capture: true })
      const account = out.split("\n").find(line => /account|logged in|email/i.test(line))?.trim()
      console.log(`[OK] Wrangler authenticated${account ? ` (${account})` : ""}.`)
    } catch {
      console.log("[FAIL] Wrangler is not authenticated. Run: pnpm exec wrangler login")
      failed = true
    }
  }

  if (!skipLint) {
    try {
      runCmd("pnpm", ["lint"])
      console.log("[OK] ESLint passed.")
    } catch {
      console.log("[FAIL] ESLint failed. Fix lint issues before deploying.")
      failed = true
    }
  }

  for (const config of configs) {
    try {
      console.log(`\nDry-run bundling ${config}...`)
      runCmd(wranglerBin(), ["deploy", "-c", config, "--dry-run"])
      console.log(`[OK] ${config} bundled cleanly.`)
    } catch {
      console.log(`[FAIL] Dry-run build failed for ${config}.`)
      failed = true
    }
  }

  if (failed) {
    throw new Error("Deployment preflight failed. Resolve the items marked [FAIL] above.")
  }
  console.log("\nPreflight passed.\n")
}

const help = `Usage: node scripts/deploy-check.mjs [options]

Validate Leisure deployment configuration, Wrangler auth, lint, and Worker builds.

Options:
  --target <dash|api|all>  Which Worker(s) to check (default: all)
  --allow-example          Warn instead of failing on example.invalid/placeholder IDs
  --skip-auth              Skip checking 'wrangler whoami'
  --skip-lint              Skip running 'pnpm lint'
  -h, --help               Show this help message`

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2).filter(arg => arg !== "--"),
      options: {
        target: { type: "string", default: "all" },
        "allow-example": { type: "boolean", default: false },
        "skip-auth": { type: "boolean", default: false },
        "skip-lint": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    })
    if (values.help) {
      console.log(help)
    } else {
      preflight({
        target: values.target,
        allowExample: values["allow-example"],
        skipAuth: values["skip-auth"],
        skipLint: values["skip-lint"],
      })
    }
  } catch (err) {
    console.error(`\nError: ${err.message}`)
    process.exitCode = 1
  }
}
