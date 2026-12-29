// Automatic zero-dependency ticket cluster analysis (TF-IDF + metadata + relations).
// Zero Node-only imports so the same module runs in Node.js and Cloudflare Workers.
import { DEFAULT_STATUSES } from "./page.mjs"

export const CLUSTER_COLORS = ["teal", "indigo", "amber", "plum", "coral", "pine", "sage", "slate"]
const DEFAULT_MIN_SIMILARITY = 0.20
const DEFAULT_MERGE_THRESHOLD = 0.18
const DEFAULT_MAX_CLUSTER_SIZE = 25
const DEFAULT_MAX_NEIGHBORS = 5
const MAX_GRAPH_NEIGHBORS = 20
const MAX_EXACT_UPGMA = 150
const TERMINAL_DEFAULT_STATUSES = new Set([
  ...DEFAULT_STATUSES.filter(s => s.category === "done" || s.category === "canceled").map(s => s.name.toLowerCase()),
  "canceled",
])

const STOPWORDS = new Set([
  "a", "about", "above", "across", "actual", "add", "added", "adding", "after", "again", "against",
  "all", "almost", "alone", "along", "already", "also", "although", "always", "am", "among", "an",
  "and", "another", "any", "anything", "are", "aren", "around", "as", "at", "be", "because", "been",
  "before", "being", "below", "between", "both", "but", "by", "can", "cannot", "cant", "change",
  "changed", "changes", "changing", "com", "could", "couldn", "current", "currently", "detail",
  "details", "did", "didn", "do", "does", "doesn", "doing", "don", "done", "dont", "down", "during",
  "each", "either", "else", "enough", "etc", "even", "ever", "every", "example", "expected", "few",
  "first", "fix", "fixed", "fixes", "fixing", "for", "from", "further", "get", "gets", "getting",
  "given", "go", "goes", "going", "got", "had", "has", "hasn", "have", "haven", "having", "he",
  "her", "here", "hers", "herself", "him", "himself", "his", "how", "however", "http", "https",
  "if", "in", "include", "including", "instead", "into", "is", "isn", "it", "its", "itself", "just",
  "keep", "last", "least", "less", "let", "like", "likely", "ll", "made", "make", "makes", "making",
  "many", "may", "maybe", "me", "might", "more", "most", "much", "must", "my", "myself", "need",
  "needed", "needs", "neither", "never", "new", "next", "no", "none", "nor", "not", "note", "notes",
  "nothing", "now", "null", "of", "off", "often", "old", "on", "once", "one", "only", "onto", "or",
  "other", "others", "our", "ours", "out", "over", "own", "per", "please", "put", "rather", "re",
  "really", "reproduce", "right", "same", "say", "see", "seem", "seems", "seen", "set", "several",
  "she", "should", "shouldn", "show", "shown", "since", "so", "some", "someone", "something",
  "sometimes", "soon", "steps", "still", "such", "summary", "sure", "take", "taken", "than", "that",
  "the", "their", "theirs", "them", "themselves", "then", "there", "these", "they", "thing", "things",
  "think", "this", "those", "though", "through", "thus", "ticket", "tickets", "time", "to", "todo",
  "too", "toward", "true", "try", "trying", "two", "under", "until", "up", "update", "updated",
  "updates", "updating", "upon", "us", "use", "used", "using", "usually", "ve", "very", "via",
  "want", "wants", "was", "wasn", "way", "we", "well", "were", "weren", "what", "whatever", "when",
  "where", "whether", "which", "while", "who", "whom", "whose", "why", "will", "with", "within",
  "without", "won", "wont", "work", "worked", "working", "works", "would", "wouldn", "www", "yes",
  "yet", "you", "your", "yours", "yourself", "false", "undefined", "issue", "issues", "task", "tasks",
])

// Serialize concurrent cluster writes per database handle so interleaved async writes never collide.
const dbLocks = new WeakMap()

function withDbLock(db, fn) {
  if (!db || typeof db !== "object") return fn()
  const prev = dbLocks.get(db) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  dbLocks.set(db, next)
  return next
}

function clusterError(message, status = 400) {
  const err = new Error(message)
  err.status = status
  return err
}

function adapter(db) {
  if (typeof db.batch === "function") {
    return {
      isD1: true,
      all: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        const res = await (args.length ? stmt.bind(...args) : stmt).all()
        return res.results ?? []
      },
      first: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        return (await (args.length ? stmt.bind(...args) : stmt).first()) ?? null
      },
      run: async (sql, ...args) => {
        const stmt = db.prepare(sql)
        return await (args.length ? stmt.bind(...args) : stmt).run()
      },
      batchAll: async queries => {
        const results = await db.batch(queries.map(q =>
          typeof q === "string" ? db.prepare(q) : db.prepare(q.sql).bind(...(q.args ?? []))))
        return results.map(res => res.results ?? [])
      },
      batchRun: async statements => {
        const CHUNK = 50
        for (let i = 0; i < statements.length; i += CHUNK) {
          const slice = statements.slice(i, i + CHUNK).map(({ sql, args = [] }) => {
            const stmt = db.prepare(sql)
            return args.length ? stmt.bind(...args) : stmt
          })
          await db.batch(slice)
        }
      },
    }
  }
  return {
    isD1: false,
    all: async (sql, ...args) => db.prepare(sql).all(...args),
    first: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    run: async (sql, ...args) => db.prepare(sql).run(...args),
    batchAll: async queries => queries.map(q =>
      typeof q === "string" ? db.prepare(q).all() : db.prepare(q.sql).all(...(q.args ?? []))),
    batchRun: async statements => {
      for (const { sql, args = [] } of statements) {
        db.prepare(sql).run(...args)
      }
    },
  }
}

async function safeAll(io, sql, ...args) {
  try {
    return await io.all(sql, ...args)
  } catch (err) {
    if (/no such table/i.test(err?.message ?? "")) return []
    throw err
  }
}

async function safeFirst(io, sql, ...args) {
  try {
    return await io.first(sql, ...args)
  } catch (err) {
    if (/no such table/i.test(err?.message ?? "")) return null
    throw err
  }
}

function isReadOnlyError(err) {
  return /readonly|read-only|query_only/i.test(err?.message ?? "")
}

function isMissingTableError(err) {
  return /no such table/i.test(err?.message ?? "")
}

function isMissingColumnError(err) {
  return /no such column|has no column named/i.test(err?.message ?? "")
}

const SELECT_CLUSTERS_SQL =
  "SELECT id,name,summary,color,keywords,top_tags,top_folder,size,cohesion,created_at,updated_at FROM clusters ORDER BY size DESC, cohesion DESC, name COLLATE NOCASE ASC"
const SELECT_CLUSTERS_LEGACY_SQL =
  "SELECT id,name,summary,color,keywords,top_tags,top_project AS top_folder,size,cohesion,created_at,updated_at FROM clusters ORDER BY size DESC, cohesion DESC, name COLLATE NOCASE ASC"

async function readClusterRows(io) {
  try {
    return await safeAll(io, SELECT_CLUSTERS_SQL)
  } catch (err) {
    if (isMissingColumnError(err)) return await safeAll(io, SELECT_CLUSTERS_LEGACY_SQL)
    throw err
  }
}

function fnv1aHex(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

function cleanText(raw, maxChars = 1600) {
  if (typeof raw !== "string" || !raw) return ""
  return raw
    .slice(0, maxChars)
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, " ")
    .replace(/\bAQU-\d+\b/gi, " ")
    .replace(/\b[a-f0-9]{12,}\b/gi, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
}

function stemToken(token) {
  if (token.length <= 3) return token
  if (token.endsWith("ies") && token.length > 4) return token.slice(0, -3) + "y"
  if (token.endsWith("sses") && token.length > 5) return token.slice(0, -2)
  if ((token.endsWith("ches") || token.endsWith("shes") || token.endsWith("xes")) && token.length > 5) {
    return token.slice(0, -2)
  }
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us") && !token.endsWith("is") &&
      !token.endsWith("cs") && token.length > 3) {
    return token.slice(0, -1)
  }
  if (token.endsWith("ing") && token.length > 5) {
    let base = token.slice(0, -3)
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2] &&
        !/[lsz]$/i.test(base)) {
      base = base.slice(0, -1)
    }
    return base
  }
  if (token.endsWith("ed") && token.length > 4 && !token.endsWith("eed")) {
    let base = token.slice(0, -2)
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2] &&
        !/[lsz]$/i.test(base)) {
      base = base.slice(0, -1)
    }
    return base
  }
  return token
}

function isHexNoise(word) {
  return word.length >= 4 && /^[0-9a-f]+$/.test(word) && /\d/.test(word) && /[a-f]/.test(word) &&
    !/^(?:v[0-9]+|[0-9]+d|d1|r2|s3|h[1-6]|b2b|e2e|a11y|i18n|l10n)$/.test(word)
}

function extractTokens(raw, maxChars = 1600) {
  const cleaned = cleanText(raw, maxChars).toLowerCase()
  const matches = cleaned.match(/[a-z0-9]{2,}/g) ?? []
  const result = []
  for (const word of matches) {
    if (/^\d+$/.test(word) || isHexNoise(word)) continue
    if (STOPWORDS.has(word)) continue
    const stem = stemToken(word)
    if (stem.length < 2 || STOPWORDS.has(stem)) continue
    result.push({ word, stem })
  }
  return result
}

function extractTags(ticket) {
  const seen = new Set()
  const out = []
  const sources = [
    ...(Array.isArray(ticket.labels) ? ticket.labels : []),
    ...(Array.isArray(ticket.tags) ? ticket.tags.map(t => (typeof t === "string" ? t : t?.name)) : []),
  ]
  for (const raw of sources) {
    if (typeof raw !== "string") continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (key === "hitl") continue
    if (!seen.has(key)) {
      seen.add(key)
      out.push(trimmed)
    }
  }
  return out
}

function extractRelationIds(ticket) {
  const ids = new Set()
  const rel = ticket.relations ?? {}
  for (const key of ["blockedBy", "blocks", "relatedTo"]) {
    for (const item of rel[key] ?? []) {
      const id = typeof item === "string" ? item : item?.id
      if (typeof id === "string" && id.trim()) ids.add(id.trim().toUpperCase())
    }
  }
  if (rel.duplicateOf?.id) ids.add(String(rel.duplicateOf.id).trim().toUpperCase())
  if (ticket.parentId) ids.add(String(ticket.parentId).trim().toUpperCase())
  return ids
}

function titleCaseWord(word) {
  if (!word) return ""
  if (/^(api|ui|ux|sql|css|html|mcp|cli|pr|qa|ci|cd|db|d1|r2|s3|jwt|sso|url|pdf|svg|png|webgl|gpu|cpu|llm|ai|3d|2d|gpg|npm|ssh|tls|ssl|cors|csrf|xss|oidc|rbac|saml|json|yaml|yml|xml|csv|tsv|tts|asr|stt|ocr|usfm|dom|cdn|dns|vpc|aws|gcp|sdk|i18n|l10n|e2e|v[0-9]+)$/i.test(word)) {
    return word.toUpperCase()
  }
  if (/^oauth$/i.test(word)) return "OAuth"
  return word[0].toUpperCase() + word.slice(1)
}

function formatPhrase(phrase) {
  return phrase.split(/\s+/).map(titleCaseWord).join(" ")
}

function slugify(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
    .replace(/-+$/, "") || "group"
}

function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

function clusterPairKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function clusterConnectedComponent(nodes, graph, simLookup, mergeThreshold, maxClusterSize) {
  if (nodes.length <= 1) return [nodes]
  if (nodes.length === 2) return [nodes]

  if (nodes.length <= MAX_EXACT_UPGMA) {
    // Exact Average-Linkage Agglomerative Clustering (UPGMA)
    const active = new Map()
    for (const idx of nodes) {
      active.set(idx, { id: idx, members: [idx] })
    }
    // Precompute initial cluster-to-cluster average similarities
    const pairSim = new Map()
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const s = simLookup(nodes[i], nodes[j])
        if (s > 0) pairSim.set(clusterPairKey(nodes[i], nodes[j]), s)
      }
    }

    while (active.size > 1) {
      let bestA = -1
      let bestB = -1
      let bestSim = -1
      const ids = [...active.keys()]
      for (let i = 0; i < ids.length; i++) {
        const aId = ids[i]
        const aCluster = active.get(aId)
        for (let j = i + 1; j < ids.length; j++) {
          const bId = ids[j]
          const bCluster = active.get(bId)
          if (aCluster.members.length + bCluster.members.length > maxClusterSize) continue
          const s = pairSim.get(clusterPairKey(aId, bId)) ?? 0
          if (s > bestSim) {
            bestSim = s
            bestA = aId
            bestB = bId
          }
        }
      }
      if (bestSim < mergeThreshold || bestA < 0) break

      const clusterA = active.get(bestA)
      const clusterB = active.get(bestB)
      const sizeA = clusterA.members.length
      const sizeB = clusterB.members.length
      const mergedMembers = [...clusterA.members, ...clusterB.members]
      active.delete(bestB)
      clusterA.members = mergedMembers

      for (const otherId of active.keys()) {
        if (otherId === bestA) continue
        const sA = pairSim.get(clusterPairKey(bestA, otherId)) ?? 0
        const sB = pairSim.get(clusterPairKey(bestB, otherId)) ?? 0
        const nextSim = (sizeA * sA + sizeB * sB) / (sizeA + sizeB)
        if (nextSim > 0) pairSim.set(clusterPairKey(bestA, otherId), nextSim)
        else pairSim.delete(clusterPairKey(bestA, otherId))
        pairSim.delete(clusterPairKey(bestB, otherId))
      }
      pairSim.delete(clusterPairKey(bestA, bestB))
    }

    return [...active.values()].map(c => c.members)
  }

  // Deterministic sparse greedy average-linkage seeding for large components (>150 tickets)
  const degree = new Map()
  for (const u of nodes) {
    let sum = 0
    for (const v of graph[u]) sum += simLookup(u, v)
    degree.set(u, sum)
  }
  const ordered = [...nodes].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a - b)
  const assigned = new Set()
  const groups = []

  for (const seed of ordered) {
    if (assigned.has(seed)) continue
    assigned.add(seed)
    const group = [seed]
    const candidates = []
    for (const n of graph[seed]) {
      if (!assigned.has(n) && simLookup(seed, n) >= mergeThreshold) candidates.push(n)
    }
    candidates.sort((a, b) => simLookup(seed, b) - simLookup(seed, a) || a - b)
    for (const cand of candidates) {
      if (group.length >= maxClusterSize) break
      let sum = 0
      for (const member of group) sum += simLookup(cand, member)
      if (sum / group.length >= mergeThreshold) {
        group.push(cand)
        assigned.add(cand)
      }
    }
    groups.push(group)
  }
  return groups
}

/**
 * Pure, deterministic ticket cluster analysis using TF-IDF + tags/folder + explicit relations.
 */
export function analyzeTickets(rawTickets, options = {}) {
  const {
    includeArchived = false,
    minSimilarity = DEFAULT_MIN_SIMILARITY,
    mergeThreshold = DEFAULT_MERGE_THRESHOLD,
    maxClusterSize = DEFAULT_MAX_CLUSTER_SIZE,
    maxNeighbors = DEFAULT_MAX_NEIGHBORS,
    terminalStatuses = TERMINAL_DEFAULT_STATUSES,
    now = Date.now(),
  } = options

  const iso = new Date(now).toISOString()
  const eligible = (rawTickets ?? []).filter(t => t && t.uuid && (includeArchived || !t.archivedAt))
  const N = eligible.length

  if (N < 2) {
    return {
      clusters: [],
      assignments: new Map(),
      meta: {
        includeArchived: Boolean(includeArchived),
        ticketCount: N,
        clusterCount: 0,
        clusteredCount: 0,
        unclusteredCount: N,
        updatedAt: iso,
      },
    }
  }

  // Track readable surface forms for every stem across the corpus
  const globalSurfaceCounts = new Map()
  const recordSurface = (stem, word) => {
    let counts = globalSurfaceCounts.get(stem)
    if (!counts) {
      counts = new Map()
      globalSurfaceCounts.set(stem, counts)
    }
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }

  const idToIndex = new Map()
  const docs = eligible.map((ticket, idx) => {
    const id = String(ticket.id ?? "").toUpperCase()
    if (id) idToIndex.set(id, idx)

    const tf = new Map()
    const addWeight = (feature, weight) => {
      tf.set(feature, (tf.get(feature) ?? 0) + weight)
    }

    // 1. Title tokens (weight 3.0) + title bigrams (weight 1.6)
    const titleTokens = extractTokens(ticket.title ?? "", 400)
    for (const { word, stem } of titleTokens) {
      recordSurface(stem, word)
      addWeight(`t:${stem}`, 3.0)
    }
    for (let i = 0; i + 1 < titleTokens.length; i++) {
      const a = titleTokens[i]
      const b = titleTokens[i + 1]
      if (a.stem !== b.stem) {
        const key = `${a.stem} ${b.stem}`
        recordSurface(key, `${a.word} ${b.word}`)
        addWeight(`b:${key}`, 1.6)
      }
    }

    // 2. Description tokens (weight 1.0)
    for (const { word, stem } of extractTokens(ticket.description ?? "", 1600)) {
      recordSurface(stem, word)
      addWeight(`t:${stem}`, 1.0)
    }

    // 3. Documents (weight 0.6)
    for (const doc of (ticket.documents ?? []).slice(0, 3)) {
      const text = [doc?.title, doc?.content].filter(Boolean).join(" ")
      for (const { word, stem } of extractTokens(text, 800)) {
        recordSurface(stem, word)
        addWeight(`t:${stem}`, 0.6)
      }
    }

    // 4. Recent comments (weight 0.45)
    for (const comment of (ticket.comments ?? []).slice(-4)) {
      for (const { word, stem } of extractTokens(comment?.body ?? "", 400)) {
        recordSurface(stem, word)
        addWeight(`t:${stem}`, 0.45)
      }
    }

    // 5. Tags/labels (weight 2.2)
    const tags = extractTags(ticket)
    for (const tag of tags) {
      addWeight(`tag:${tag.toLowerCase()}`, 2.2)
    }

    // 6. Folder (weight 1.5)
    const folder = (typeof ticket.folder === "string"
      ? ticket.folder
      : (ticket.folder?.name ?? ticket.folderName ?? "")).trim()
    if (folder) {
      addWeight(`folder:${folder.toLowerCase()}`, 1.5)
    }

    return {
      idx,
      ticket,
      tags,
      folder,
      relations: extractRelationIds(ticket),
      tf,
    }
  })

  // Document frequency per feature
  const df = new Map()
  for (const doc of docs) {
    for (const feature of doc.tf.keys()) {
      df.set(feature, (df.get(feature) ?? 0) + 1)
    }
  }

  // Drop features appearing in >75% of tickets when corpus is large enough (avoids giant generic blobs)
  const maxDf = N >= 8 ? Math.floor(N * 0.75) : N

  // Compute L2-normalized TF-IDF vectors and build compact inverted index (top features per ticket)
  const MAX_INDEXED_FEATURES = 32
  const inverted = new Map()
  const vectors = docs.map((doc, idx) => {
    const vec = new Map()
    let normSq = 0
    for (const [feature, rawTf] of doc.tf) {
      const freq = df.get(feature) ?? 0
      if (freq > maxDf && !feature.startsWith("folder:")) continue
      const idf = Math.log((N + 1) / (freq + 1)) + 1
      const w = (1 + Math.log(rawTf)) * idf
      vec.set(feature, w)
      normSq += w * w
    }
    const norm = Math.sqrt(normSq) || 1
    const entries = []
    for (const [feature, w] of vec) {
      const nw = w / norm
      vec.set(feature, nw)
      if ((df.get(feature) ?? 0) >= 2) entries.push([feature, nw])
    }
    if (entries.length > MAX_INDEXED_FEATURES) {
      entries.sort((a, b) => b[1] - a[1])
      entries.length = MAX_INDEXED_FEATURES
    }
    for (const [feature, nw] of entries) {
      let postings = inverted.get(feature)
      if (!postings) {
        postings = []
        inverted.set(feature, postings)
      }
      postings.push([idx, nw])
    }
    return vec
  })

  // Accumulate sparse pairwise cosine similarities via inverted index
  const pairDots = new Map()
  const addDot = (a, b, delta) => {
    const key = a < b ? a * N + b : b * N + a
    pairDots.set(key, (pairDots.get(key) ?? 0) + delta)
  }

  const maxPosting = N > 300 ? 220 : 400
  for (const postings of inverted.values()) {
    if (postings.length > maxPosting) continue
    for (let i = 0; i < postings.length; i++) {
      const [u, wu] = postings[i]
      for (let j = i + 1; j < postings.length; j++) {
        const [v, wv] = postings[j]
        addDot(u, v, wu * wv)
      }
    }
  }

  // Add explicit relation bonus (+0.22, capped at 1.0)
  const relationPairs = new Set()
  for (const doc of docs) {
    for (const relId of doc.relations) {
      const otherIdx = idToIndex.get(relId)
      if (otherIdx === undefined || otherIdx === doc.idx) continue
      const key = doc.idx < otherIdx ? doc.idx * N + otherIdx : otherIdx * N + doc.idx
      relationPairs.add(key)
    }
  }
  for (const key of relationPairs) {
    pairDots.set(key, Math.min(1, (pairDots.get(key) ?? 0) + 0.22))
  }

  // Build sparse top-K similarity graph with edges >= minSimilarity
  const adjLists = Array.from({ length: N }, () => [])
  const simMap = new Map()
  for (const [key, rawSim] of pairDots) {
    const sim = Math.min(1, rawSim)
    if (sim < minSimilarity) continue
    const u = Math.floor(key / N)
    const v = key - u * N
    simMap.set(key, sim)
    adjLists[u].push([v, sim])
    adjLists[v].push([u, sim])
  }

  // Keep top MAX_GRAPH_NEIGHBORS per node (mutualized for connected components)
  const graph = Array.from({ length: N }, () => new Set())
  for (let u = 0; u < N; u++) {
    adjLists[u].sort((a, b) => b[1] - a[1] || a[0] - b[0])
    for (const [v] of adjLists[u].slice(0, MAX_GRAPH_NEIGHBORS)) {
      graph[u].add(v)
      graph[v].add(u)
    }
  }

  const simLookup = (a, b) => {
    if (a === b) return 1
    const key = a < b ? a * N + b : b * N + a
    return simMap.get(key) ?? Math.min(1, pairDots.get(key) ?? 0)
  }

  // Find connected components and run UPGMA within each component
  const visited = new Uint8Array(N)
  const rawGroups = []
  for (let i = 0; i < N; i++) {
    if (visited[i] || graph[i].size === 0) continue
    const component = []
    const queue = [i]
    visited[i] = 1
    while (queue.length) {
      const curr = queue.pop()
      component.push(curr)
      for (const nxt of graph[curr]) {
        if (!visited[nxt]) {
          visited[nxt] = 1
          queue.push(nxt)
        }
      }
    }
    const subClusters = clusterConnectedComponent(component, graph, simLookup, mergeThreshold, maxClusterSize)
    for (const members of subClusters) {
      if (members.length >= 2) rawGroups.push(members)
    }
  }

  // Precompute best readable surface form for every stem once (O(V), zero repeated regex work)
  const bestSurfaceByStem = new Map()
  for (const [stem, counts] of globalSurfaceCounts) {
    let bestWord = stem
    let bestCount = -1
    for (const [word, count] of counts) {
      if (count > bestCount || (count === bestCount && word.length < bestWord.length)) {
        bestCount = count
        bestWord = word
      }
    }
    bestSurfaceByStem.set(stem, bestWord)
  }
  const surfaceFor = stem => bestSurfaceByStem.get(stem) ?? stem

  // Build cluster metadata, keywords, names, cohesion, and per-ticket scores/neighbors
  const provisional = rawGroups.map(members => {
    // Sum TF-IDF weights across members for keywords
    const featureScores = new Map()
    const featureDocHits = new Map()
    const tagCounts = new Map()
    const folderCounts = new Map()
    let openCount = 0

    for (const idx of members) {
      const doc = docs[idx]
      const statusKey = String(doc.ticket.status ?? "").toLowerCase()
      if (!doc.ticket.archivedAt && !terminalStatuses.has(statusKey)) openCount++

      for (const [feature, weight] of vectors[idx]) {
        if (feature.startsWith("t:") || feature.startsWith("b:")) {
          featureScores.set(feature, (featureScores.get(feature) ?? 0) + weight)
          featureDocHits.set(feature, (featureDocHits.get(feature) ?? 0) + 1)
        }
      }
      for (const tag of doc.tags) {
        const key = tag.toLowerCase()
        const entry = tagCounts.get(key) ?? { name: tag, count: 0 }
        entry.count++
        tagCounts.set(key, entry)
      }
      if (doc.folder) {
        const key = doc.folder.toLowerCase()
        const entry = folderCounts.get(key) ?? { name: doc.folder, count: 0 }
        entry.count++
        folderCounts.set(key, entry)
      }
    }

    // Rank keywords: favor terms shared by >=2 members in the cluster
    const rankedFeatures = [...featureScores.entries()]
      .map(([feature, score]) => {
        const hits = featureDocHits.get(feature) ?? 1
        const coverageBoost = hits >= 2 ? 1.5 : 0.75
        const isBigram = feature.startsWith("b:")
        return {
          feature,
          stem: feature.slice(2),
          isBigram,
          hits,
          score: score * coverageBoost * (isBigram ? 1.15 : 1),
        }
      })
      .sort((a, b) => b.score - a.score || a.stem.localeCompare(b.stem))

    const keywords = []
    const coveredStems = new Set()
    for (const item of rankedFeatures) {
      if (keywords.length >= 6) break
      const parts = item.stem.split(" ")
      if (parts.every(p => coveredStems.has(p))) continue
      const surface = surfaceFor(item.stem)
      keywords.push({ stem: item.stem, label: surface, isBigram: item.isBigram })
      for (const p of parts) coveredStems.add(p)
    }

    const topTags = [...tagCounts.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 4)
      .map(t => t.name)

    const bestFolder = [...folderCounts.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))[0]
    const topFolder = bestFolder && bestFolder.count / members.length >= 0.5 ? bestFolder.name : ""

    // Average pairwise similarity (cohesion)
    let pairSum = 0
    let pairCount = 0
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        pairSum += simLookup(members[i], members[j])
        pairCount++
      }
    }
    const cohesion = pairCount ? round3(pairSum / pairCount) : 0

    // Generate concise human-readable cluster name without overlapping words
    const nameParts = []
    const nameWords = new Set()
    for (const kw of keywords) {
      const formatted = formatPhrase(kw.label)
      const tokens = kw.stem.split(" ")
      if (tokens.some(t => nameWords.has(t))) continue
      nameParts.push(formatted)
      for (const t of tokens) nameWords.add(t)
      if (nameParts.length >= 2) break
    }
    let name
    if (nameParts.length >= 2) {
      name = `${nameParts[0]} & ${nameParts[1]}`
    } else if (nameParts.length === 1) {
      name = topFolder && !nameParts[0].toLowerCase().includes(topFolder.toLowerCase())
        ? `${topFolder} · ${nameParts[0]}`
        : nameParts[0]
    } else if (topTags.length) {
      name = topTags.slice(0, 2).join(" & ")
    } else if (topFolder) {
      name = topFolder
    } else {
      name = "Related Tickets"
    }
    if (name.length > 60) name = name.slice(0, 59).trimEnd() + "…"

    const summaryParts = [`${members.length} tickets (${openCount} open)`]
    if (topFolder) summaryParts.push(`Folder: ${topFolder}`)
    if (topTags.length) summaryParts.push(`Tags: ${topTags.slice(0, 3).map(t => `#${t}`).join(", ")}`)
    if (keywords.length) summaryParts.push(`Terms: ${keywords.slice(0, 4).map(k => k.label).join(", ")}`)

    return {
      members,
      name,
      summary: summaryParts.join(" · "),
      keywords: keywords.map(k => k.label),
      topTags,
      topFolder,
      size: members.length,
      openCount,
      cohesion,
      signature: [
        ...keywords.slice(0, 3).map(k => k.stem),
        ...topTags.slice(0, 2).map(t => t.toLowerCase()),
        topFolder.toLowerCase(),
      ].filter(Boolean).join("|") || members.map(i => docs[i].ticket.uuid).sort().join("|"),
    }
  })

  // Sort clusters by size DESC, cohesion DESC, name ASC
  provisional.sort((a, b) =>
    b.size - a.size || b.cohesion - a.cohesion || a.name.localeCompare(b.name, "en", { sensitivity: "base" }))

  // Deduplicate names and assign deterministic IDs & colors
  const usedIds = new Set()
  const usedNames = new Map()
  const clusters = []
  const assignments = new Map()
  let clusteredCount = 0

  for (let cIdx = 0; cIdx < provisional.length; cIdx++) {
    const item = provisional[cIdx]
    let finalName = item.name
    const nameKey = finalName.toLowerCase()
    const seenCount = usedNames.get(nameKey) ?? 0
    if (seenCount > 0) {
      const extraKw = item.keywords[2] ? formatPhrase(item.keywords[2]) : `#${seenCount + 1}`
      finalName = `${finalName} (${extraKw})`
    }
    usedNames.set(nameKey, seenCount + 1)

    const baseId = `cl-${slugify(item.keywords.slice(0, 2).join(" ") || finalName)}-${fnv1aHex(item.signature).slice(0, 6)}`
    let clusterId = baseId
    let suffix = 2
    while (usedIds.has(clusterId)) {
      clusterId = `${baseId}-${suffix++}`
    }
    usedIds.add(clusterId)

    const color = CLUSTER_COLORS[cIdx % CLUSTER_COLORS.length]
    const ticketIds = item.members
      .map(i => docs[i].ticket.id)
      .filter(Boolean)
      .sort((a, b) => Number(b.slice(4)) - Number(a.slice(4)))

    clusters.push({
      id: clusterId,
      name: finalName,
      summary: item.summary,
      color,
      keywords: item.keywords,
      topTags: item.topTags,
      topFolder: item.topFolder,
      size: item.size,
      openCount: item.openCount,
      cohesion: item.cohesion,
      ticketIds,
      createdAt: iso,
      updatedAt: iso,
    })

    for (const u of item.members) {
      const ticket = docs[u].ticket
      let sum = 0
      const peers = []
      for (const v of item.members) {
        if (u === v) continue
        const s = simLookup(u, v)
        sum += s
        peers.push({
          id: docs[v].ticket.id,
          uuid: docs[v].ticket.uuid,
          title: docs[v].ticket.title,
          status: docs[v].ticket.status,
          similarity: round3(s),
        })
      }
      peers.sort((a, b) => b.similarity - a.similarity || Number(b.id.slice(4)) - Number(a.id.slice(4)))
      const score = item.members.length > 1 ? round3(sum / (item.members.length - 1)) : 0
      assignments.set(ticket.uuid, {
        clusterId,
        score,
        neighbors: peers.slice(0, maxNeighbors),
      })
      clusteredCount++
    }
  }

  return {
    clusters,
    assignments,
    meta: {
      includeArchived: Boolean(includeArchived),
      ticketCount: N,
      clusterCount: clusters.length,
      clusteredCount,
      unclusteredCount: N - clusteredCount,
      updatedAt: iso,
    },
  }
}

export function formatClusterRow(row) {
  return {
    id: row.id,
    name: row.name,
    summary: row.summary ?? "",
    color: row.color || "teal",
    keywords: parseJsonArray(row.keywords),
    topTags: parseJsonArray(row.top_tags),
    topFolder: row.top_folder ?? row.top_project ?? "",
    size: Number(row.size ?? 0),
    cohesion: Number(row.cohesion ?? 0),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  }
}

export function formatClusterMeta(row) {
  if (!row) {
    return {
      fingerprint: "",
      includeArchived: false,
      ticketCount: 0,
      clusterCount: 0,
      clusteredCount: 0,
      unclusteredCount: 0,
      updatedAt: null,
    }
  }
  return {
    fingerprint: row.fingerprint ?? "",
    includeArchived: Boolean(row.include_archived),
    ticketCount: Number(row.ticket_count ?? 0),
    clusterCount: Number(row.cluster_count ?? 0),
    clusteredCount: Number(row.clustered_count ?? 0),
    unclusteredCount: Number(row.unclustered_count ?? 0),
    updatedAt: row.updated_at ?? null,
  }
}

export async function computeClusterFingerprint(db, includeArchived = false) {
  const io = adapter(db)
  const queries = [
    "SELECT digest, total FROM current_snapshot WHERE singleton=1",
    "SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS max_upd, COALESCE(SUM(archived), 0) AS arch FROM local_tickets",
    "SELECT COUNT(*) AS n, COALESCE(MAX(assigned_at), '') AS max_at FROM ticket_tags",
    "SELECT COUNT(*) AS n, COALESCE(MAX(assigned_at), '') AS max_at FROM ticket_folders",
    "SELECT id, name FROM folders ORDER BY id ASC",
  ]
  let rows
  try {
    rows = await io.batchAll(queries)
  } catch (err) {
    if (!isMissingTableError(err)) throw err
    rows = await Promise.all(queries.map(sql => safeAll(io, sql)))
  }
  const snap = rows[0]?.[0]
  const local = rows[1]?.[0]
  const tags = rows[2]?.[0]
  const ticketFolders = rows[3]?.[0]
  const folderRows = rows[4] ?? []
  const folderSig = fnv1aHex(folderRows.map(f => `${f.id}:${f.name}`).join("|"))
  return [
    includeArchived ? "arch:1" : "arch:0",
    `snap:${snap?.digest ?? ""}:${snap?.total ?? 0}`,
    `loc:${local?.n ?? 0}:${local?.max_upd ?? ""}:${local?.arch ?? 0}`,
    `tags:${tags?.n ?? 0}:${tags?.max_at ?? ""}`,
    `folders:${ticketFolders?.n ?? 0}:${ticketFolders?.max_at ?? ""}:${folderRows.length}:${folderSig}`,
  ].join("|")
}

async function loadUnifiedTicketsForClustering(io) {
  const queries = [
    `SELECT number, uuid, payload FROM tickets
     WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)`,
    "SELECT number, uuid, payload FROM local_tickets",
    "SELECT uuid, tag FROM ticket_tags",
    "SELECT name, category FROM statuses",
    "SELECT id, name, color FROM folders",
    "SELECT uuid, folder_id FROM ticket_folders",
  ]
  let loaded
  try {
    loaded = await io.batchAll(queries)
  } catch (err) {
    if (!isMissingTableError(err)) throw err
    loaded = await Promise.all(queries.map(sql => safeAll(io, sql)))
  }
  const [linearRows, localRows, tagRows, statusRows, folderRows, ticketFolderRows] = loaded
  const tagsByUuid = new Map()
  for (const row of tagRows) {
    let list = tagsByUuid.get(row.uuid)
    if (!list) {
      list = []
      tagsByUuid.set(row.uuid, list)
    }
    list.push(row.tag)
  }
  const folderById = new Map((folderRows ?? []).map(f => [f.id, { id: f.id, name: f.name, color: f.color }]))
  const folderByUuid = new Map()
  for (const row of ticketFolderRows ?? []) {
    const folder = folderById.get(row.folder_id)
    if (folder) folderByUuid.set(row.uuid, folder)
  }

  const localUuids = new Set(localRows.map(r => r.uuid))
  const localNumbers = new Set(localRows.map(r => r.number))
  const combined = []
  for (const row of localRows) {
    try {
      const parsed = JSON.parse(row.payload)
      combined.push({
        ...parsed,
        tags: tagsByUuid.get(row.uuid) ?? [],
        folder: folderByUuid.get(row.uuid) ?? null,
      })
    } catch { /* skip malformed */ }
  }
  for (const row of linearRows) {
    if (localUuids.has(row.uuid) || localNumbers.has(row.number)) continue
    try {
      const parsed = JSON.parse(row.payload)
      combined.push({
        ...parsed,
        tags: tagsByUuid.get(row.uuid) ?? [],
        folder: folderByUuid.get(row.uuid) ?? null,
      })
    } catch { /* skip malformed */ }
  }

  const terminalStatuses = statusRows.length
    ? new Set(statusRows.filter(s => s.category === "done" || s.category === "canceled").map(s => s.name.toLowerCase()))
    : new Set(TERMINAL_DEFAULT_STATUSES)
  if (terminalStatuses.has("cancelled")) terminalStatuses.add("canceled")
  if (terminalStatuses.has("canceled")) terminalStatuses.add("cancelled")

  return { tickets: combined, terminalStatuses }
}

/**
 * Recompute all ticket clusters and persist them to D1 / SQLite.
 * Safe to invoke automatically after any ticket or tag write.
 */
export async function recomputeClusters(db, { includeArchived, force = true, now = Date.now() } = {}) {
  return await withDbLock(db, async () => {
    const io = adapter(db)
    const [existingMetaRow, prevClusters, prevMemberships] = await Promise.all([
      safeFirst(io,
        "SELECT fingerprint, include_archived, ticket_count, cluster_count, clustered_count, unclustered_count, updated_at FROM cluster_meta WHERE singleton=1"),
      safeAll(io, "SELECT id, created_at FROM clusters"),
      safeAll(io, "SELECT uuid, cluster_id FROM ticket_clusters"),
    ])
    const existingMeta = formatClusterMeta(existingMetaRow)
    const useArchived = includeArchived !== undefined ? Boolean(includeArchived) : existingMeta.includeArchived
    const fingerprint = await computeClusterFingerprint(db, useArchived)

    if (!force && existingMeta.updatedAt && existingMeta.fingerprint === fingerprint &&
        existingMeta.includeArchived === useArchived) {
      const rows = await readClusterRows(io)
      return { meta: existingMeta, clusters: rows.map(formatClusterRow), skipped: true }
    }

    const { tickets, terminalStatuses } = await loadUnifiedTicketsForClustering(io)
    const analysis = analyzeTickets(tickets, {
      includeArchived: useArchived,
      terminalStatuses,
      now,
    })

    // Preserve stable cluster IDs (and createdAt) when a cluster keeps >=50% member overlap
    if (prevMemberships.length && analysis.clusters.length) {
      const prevCreated = new Map(prevClusters.map(c => [c.id, c.created_at]))
      const oldMembersByCluster = new Map()
      for (const row of prevMemberships) {
        let set = oldMembersByCluster.get(row.cluster_id)
        if (!set) {
          set = new Set()
          oldMembersByCluster.set(row.cluster_id, set)
        }
        set.add(row.uuid)
      }
      const newMembersByCluster = new Map()
      for (const [uuid, info] of analysis.assignments) {
        let set = newMembersByCluster.get(info.clusterId)
        if (!set) {
          set = new Set()
          newMembersByCluster.set(info.clusterId, set)
        }
        set.add(uuid)
      }
      const claimedOldIds = new Set()
      const idRemap = new Map()
      const usedFinalIds = new Set()
      for (const cluster of analysis.clusters) {
        const members = newMembersByCluster.get(cluster.id) ?? new Set()
        let bestOldId = null
        let bestJaccard = 0
        for (const [oldId, oldSet] of oldMembersByCluster) {
          if (claimedOldIds.has(oldId)) continue
          let inter = 0
          for (const u of members) {
            if (oldSet.has(u)) inter++
          }
          if (!inter) continue
          const union = members.size + oldSet.size - inter
          const jaccard = inter / union
          if (jaccard >= 0.5 && jaccard > bestJaccard) {
            bestJaccard = jaccard
            bestOldId = oldId
          }
        }
        if (bestOldId) {
          claimedOldIds.add(bestOldId)
          idRemap.set(cluster.id, bestOldId)
          cluster.id = bestOldId
          if (prevCreated.get(bestOldId)) cluster.createdAt = prevCreated.get(bestOldId)
          usedFinalIds.add(bestOldId)
        } else {
          let candidate = cluster.id
          let n = 2
          while (usedFinalIds.has(candidate) || claimedOldIds.has(candidate)) {
            candidate = `${cluster.id}-${n++}`
          }
          if (candidate !== cluster.id) {
            idRemap.set(cluster.id, candidate)
            cluster.id = candidate
          }
          usedFinalIds.add(cluster.id)
        }
      }
      if (idRemap.size) {
        for (const info of analysis.assignments.values()) {
          const nextId = idRemap.get(info.clusterId)
          if (nextId) info.clusterId = nextId
        }
      }
    }

    const buildStatements = topCol => {
      const statements = [
        { sql: "DELETE FROM ticket_clusters" },
        { sql: "DELETE FROM clusters" },
      ]
      // Multi-row inserts stay well under D1's 100-parameter-per-statement limit while cutting round-trips ~10x.
      const CLUSTER_BATCH = 8
      for (let i = 0; i < analysis.clusters.length; i += CLUSTER_BATCH) {
        const slice = analysis.clusters.slice(i, i + CLUSTER_BATCH)
        const placeholders = slice.map(() => "(?,?,?,?,?,?,?,?,?,?,?)").join(",")
        const args = []
        for (const cluster of slice) {
          args.push(
            cluster.id,
            cluster.name,
            cluster.summary,
            cluster.color,
            JSON.stringify(cluster.keywords),
            JSON.stringify(cluster.topTags),
            cluster.topFolder,
            cluster.size,
            cluster.cohesion,
            cluster.createdAt,
            cluster.updatedAt,
          )
        }
        statements.push({
          sql: `INSERT OR REPLACE INTO clusters
            (id, name, summary, color, keywords, top_tags, ${topCol}, size, cohesion, created_at, updated_at)
            VALUES ${placeholders}`,
          args,
        })
      }
      const assignmentEntries = [...analysis.assignments.entries()]
      const ASSIGN_BATCH = 15
      for (let i = 0; i < assignmentEntries.length; i += ASSIGN_BATCH) {
        const slice = assignmentEntries.slice(i, i + ASSIGN_BATCH)
        const placeholders = slice.map(() => "(?,?,?,?,?)").join(",")
        const args = []
        for (const [uuid, info] of slice) {
          args.push(
            uuid,
            info.clusterId,
            info.score,
            JSON.stringify(info.neighbors),
            analysis.meta.updatedAt,
          )
        }
        statements.push({
          sql: `INSERT OR REPLACE INTO ticket_clusters
            (uuid, cluster_id, score, neighbors, assigned_at)
            VALUES ${placeholders}`,
          args,
        })
      }
      statements.push({
        sql: `INSERT OR REPLACE INTO cluster_meta
          (singleton, fingerprint, include_archived, ticket_count, cluster_count, clustered_count, unclustered_count, updated_at)
          VALUES (1,?,?,?,?,?,?,?)`,
        args: [
          fingerprint,
          useArchived ? 1 : 0,
          analysis.meta.ticketCount,
          analysis.meta.clusterCount,
          analysis.meta.clusteredCount,
          analysis.meta.unclusteredCount,
          analysis.meta.updatedAt,
        ],
      })
      return statements
    }

    try {
      await io.batchRun(buildStatements("top_folder"))
    } catch (err) {
      if (isMissingColumnError(err)) {
        try {
          await io.run("ALTER TABLE clusters RENAME COLUMN top_project TO top_folder")
          await io.batchRun(buildStatements("top_folder"))
        } catch (migrateErr) {
          if (isMissingTableError(migrateErr) || isReadOnlyError(migrateErr)) {
            return {
              meta: { ...analysis.meta, fingerprint },
              clusters: analysis.clusters,
              persisted: false,
            }
          }
          await io.batchRun(buildStatements("top_project"))
        }
      } else if (isMissingTableError(err) || isReadOnlyError(err)) {
        return {
          meta: { ...analysis.meta, fingerprint },
          clusters: analysis.clusters,
          persisted: false,
        }
      } else {
        throw err
      }
    }

    return {
      meta: { ...analysis.meta, fingerprint },
      clusters: analysis.clusters,
      persisted: true,
    }
  })
}

/**
 * Lightweight hook called automatically after ticket or tag mutations.
 * Never throws on legacy DBs that lack cluster tables or on read-only replicas.
 */
export async function syncClusters(db, options = {}) {
  try {
    return await recomputeClusters(db, { force: true, ...options })
  } catch (err) {
    if (isMissingTableError(err) || isReadOnlyError(err)) return null
    throw err
  }
}

/**
 * Read-only check indicating whether clusters need to be built or refreshed
 * (e.g. after an external snapshot publish or initial database migration).
 */
export async function needsClusterRefresh(db) {
  const io = adapter(db)
  const existing = await safeFirst(io,
    "SELECT fingerprint, include_archived, updated_at FROM cluster_meta WHERE singleton=1")
  if (!existing || !existing.updated_at) return true
  const current = await computeClusterFingerprint(db, Boolean(existing.include_archived))
  return existing.fingerprint !== current
}

/**
 * Ensures clusters are up to date before serving a read (lazy catch-up after
 * external D1 snapshot imports or initial migration). Fast no-op when fresh.
 */
export async function ensureClustersFresh(db, { now = Date.now() } = {}) {
  try {
    const stale = await needsClusterRefresh(db)
    if (!stale) return false
    await recomputeClusters(db, { force: true, now })
    return true
  } catch (err) {
    if (isMissingTableError(err) || isReadOnlyError(err)) return false
    throw err
  }
}

export async function listClusters(db) {
  const io = adapter(db)
  const [metaRow, clusterRows] = await Promise.all([
    safeFirst(io,
      "SELECT fingerprint, include_archived, ticket_count, cluster_count, clustered_count, unclustered_count, updated_at FROM cluster_meta WHERE singleton=1"),
    readClusterRows(io),
  ])
  return {
    meta: formatClusterMeta(metaRow),
    clusters: clusterRows.map(formatClusterRow),
  }
}

export function findCluster(clusters, ref) {
  if (typeof ref !== "string" || !ref.trim()) throw clusterError("Cluster reference is required")
  const raw = ref.trim()
  const found = (clusters ?? []).find(c =>
    c.id === raw ||
    c.id.toLowerCase() === raw.toLowerCase() ||
    c.name.toLowerCase() === raw.toLowerCase())
  if (!found) throw clusterError(`Cluster not found: ${ref}`, 404)
  return found
}

export async function getClusterDetail(db, ref) {
  const io = adapter(db)
  const { meta, clusters } = await listClusters(db)
  const cluster = findCluster(clusters, ref)
  const memberships = await safeAll(io,
    "SELECT uuid, score, neighbors FROM ticket_clusters WHERE cluster_id=? ORDER BY score DESC",
    cluster.id,
  )
  const uuids = memberships.map(m => m.uuid)
  const scoreByUuid = new Map(memberships.map(m => [m.uuid, {
    score: Number(m.score ?? 0),
    neighbors: parseJsonArray(m.neighbors),
  }]))

  const byUuid = new Map()
  const folderByUuid = new Map()
  if (uuids.length) {
    const jsonUuids = JSON.stringify(uuids)
    const [localRows, linearRows, folderRows] = await Promise.all([
      safeAll(io,
        "SELECT uuid, payload FROM local_tickets WHERE uuid IN (SELECT value FROM json_each(?))",
        jsonUuids),
      safeAll(io,
        `SELECT uuid, payload FROM tickets
         WHERE snapshot=(SELECT digest FROM current_snapshot WHERE singleton=1)
           AND uuid IN (SELECT value FROM json_each(?))`,
        jsonUuids),
      safeAll(io,
        `SELECT tf.uuid, f.id, f.name, f.color
         FROM ticket_folders tf JOIN folders f ON f.id = tf.folder_id
         WHERE tf.uuid IN (SELECT value FROM json_each(?))`,
        jsonUuids),
    ])
    for (const r of linearRows) {
      try { byUuid.set(r.uuid, JSON.parse(r.payload)) } catch { /* skip */ }
    }
    for (const r of localRows) {
      try { byUuid.set(r.uuid, { ...JSON.parse(r.payload), source: "leisure" }) } catch { /* skip */ }
    }
    for (const r of folderRows) {
      folderByUuid.set(r.uuid, { id: r.id, name: r.name, color: r.color })
    }
  }

  const tickets = memberships
    .map(m => {
      const rec = byUuid.get(m.uuid)
      if (!rec) return null
      const info = scoreByUuid.get(m.uuid)
      return {
        id: rec.id,
        uuid: rec.uuid,
        title: rec.title,
        status: rec.status,
        priority: rec.priority,
        assignee: rec.assignee,
        folder: folderByUuid.get(m.uuid) ?? null,
        archivedAt: rec.archivedAt ?? null,
        updatedAt: rec.updatedAt,
        clusterScore: info?.score ?? 0,
        similarTickets: info?.neighbors ?? [],
      }
    })
    .filter(Boolean)

  return { cluster, meta, tickets }
}

export async function handleClusterAction(db, data, now = Date.now()) {
  const action = data?.action || "recompute"
  switch (action) {
    case "recompute": {
      const includeArchived = typeof data?.includeArchived === "boolean" ? data.includeArchived : undefined
      return await recomputeClusters(db, { includeArchived, force: true, now })
    }
    case "list": {
      await ensureClustersFresh(db, { now })
      return await listClusters(db)
    }
    case "get": {
      await ensureClustersFresh(db, { now })
      return await getClusterDetail(db, data?.id ?? data?.cluster)
    }
    default:
      throw clusterError("Unknown cluster action")
  }
}
