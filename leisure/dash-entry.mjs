import links from "./.wrangler/decision-links.json"
import { dashboard } from "./dash.mjs"

export default {
  fetch(request, env) {
    return dashboard(request, env, links)
  },
}
