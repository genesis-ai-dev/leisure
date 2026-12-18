// Bundle only decision titles and GitHub links with the Worker, outside web/.
import { mkdirSync, writeFileSync } from "node:fs"
import { decisions } from "./explorer.mjs"

const dir = new URL("./.wrangler/", import.meta.url)
mkdirSync(dir, { recursive: true })
writeFileSync(new URL("decision-links.json", dir), JSON.stringify(Object.fromEntries(decisions())))
