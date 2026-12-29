import links from "./.wrangler/decision-links.json"
import { ensureClustersFresh } from "./clusters.mjs"
import { dashboard } from "./dash.mjs"
import { rolloverExpiredCycles } from "./organize.mjs"

export default {
  fetch(request, env, ctx) {
    return dashboard(request, env, links, ctx)
  },
  async scheduled(_event, env) {
    await rolloverExpiredCycles(env.DB)
    await ensureClustersFresh(env.DB)
  },
}
