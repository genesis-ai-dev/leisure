import { project, repository } from "./web/site.mjs"
import { execFileSync } from "node:child_process"

// A tag suffix can diverge from the branch suffix. Verify the annotation
// against the peeled commit, then compare the release to its production base.
const branchName = /^release\/20\d\d\/\d\d\/\d\d(?:-\d{2,})?$/
const calver = /^20\d\d\.\d\d\.\d\d\.\d{2,}$/
const sha = /^[a-f0-9]{40}$/
const sort = (a, b) => a.localeCompare(b, "en", { numeric: true })

export function refs(text) {
  const branches = {}, tags = {}
  for (const line of text.trim().split("\n")) {
    const [hash, name] = line.split(/\s+/)
    if (!sha.test(hash) || !name) throw new Error("Invalid Git ref")
    if (name.startsWith("refs/heads/") && branchName.test(name.slice(11))) {
      branches[name.slice(11)] = hash
    }
    if (name.startsWith("refs/tags/") && calver.test(name.slice(10))) {
      tags[name.slice(10)] = hash
    }
  }
  if (!Object.keys(tags).length || !Object.keys(branches).length) {
    throw new Error("Incomplete release inventory")
  }
  return { branches, tags }
}

export function annotated(name, hash, record) {
  const branch = /^Release branch: (.+)$/m.exec(record.message)?.[1]
  const deployed = /^Deployed commit: [a-f0-9]+ \(([a-f0-9]{40})\)$/m.exec(record.message)?.[1]
  if (!branchName.test(branch) || record.tag !== name || record.sha !== hash ||
      !deployed || deployed !== record.object?.sha || record.object.type !== "commit") {
    throw new Error("Production annotation mismatch")
  }
  return { name, branch, deployed }
}

export function releaseIds(data) {
  if (!["ahead", "identical"].includes(data.status)
    || data.total_commits !== data.commits.length) throw new Error("Incomplete release comparison")
  const ids = new Set()
  for (const commit of data.commits) {
    const subject = commit.commit.message.split("\n", 1)[0]
    for (const id of subject.match(/\bAQU-[1-9]\d*\b/gi) ?? []) ids.add(id.toUpperCase())
  }
  return [...ids].sort(sort)
}

export function advance(prior, live, api) {
  if (prior?.complete) return prior
  const known = Object.keys(live.branches).sort(sort)
  const tags = Object.keys(live.tags).sort(sort)
  const latest = tags.at(-1)
  if (!prior) return { known, latest, base: live.tags[latest], samples: 0, ids: [] }
  if (live.tags[prior.latest] !== prior.base) throw new Error("Production base changed")
  const readTag = name => annotated(name, live.tags[name], api("git/tags/" + live.tags[name]))
  let next = { ...prior }
  const missed = []
  for (const name of tags.filter(t => sort(t, prior.latest) > 0)) {
    const tag = readTag(name)
    if (tag.branch === prior.branch && prior.samples > 0) {
      // Capture the final commit even if the branch has since moved or vanished.
      const span = api("compare/" + prior.cut + "..." + tag.deployed)
      if (!["ahead", "identical"].includes(span.status)) {
        throw new Error("Production tag does not contain the observed cut")
      }
      const ids = releaseIds(api("compare/" + prior.latest + "..." + tag.deployed))
      return { ...prior, complete: true, tag: name, deployed: tag.deployed, ids, missed }
    }
    if (!prior.known.includes(tag.branch)) missed.push(tag.branch)
    next = { ...next, latest: name, base: live.tags[name] }
  }
  const retired = new Set([...prior.known, ...missed])
  const branch = known.find(b => !retired.has(b))
  if (prior.branch && prior.branch !== branch) missed.push(prior.branch)
  next.known = [...new Set([...retired, ...missed])]
  next.missed = missed
  if (!branch) return { ...next, branch: null, samples: 0, ids: [] }
  const head = live.branches[branch]
  const same = branch === prior.branch
  const ids = same && prior.head === head && prior.latest === next.latest
    ? prior.ids : releaseIds(api("compare/" + next.latest + "..." + head))
  return { ...next, branch, head, cut: same ? prior.cut : head, ids,
    samples: same ? prior.samples + 1 : 1 }
}

export function observe(prior) {
  if (prior?.complete) return prior
  const read = (cmd, args) => execFileSync(cmd, args, {
    timeout: 45000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  })
  const live = refs(read("git", ["ls-remote", "--refs",
    project + ".git", "refs/heads/release/20*", "refs/tags/20*"]))
  return advance(prior, live, path =>
    JSON.parse(read("gh", ["api", "repos/" + repository + "/" + path])))
}
