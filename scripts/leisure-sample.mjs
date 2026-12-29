import { randomUUID } from "node:crypto"
import { TEAM } from "../leisure/snapshot.mjs"

export function sample(n, overrides = {}) {
  return {
    id: `AQU-${n}`,
    uuid: randomUUID(),
    teamId: TEAM,
    title: "Offline notebook " + n,
    createdAt: "2026-12-14T09:00:00Z",
    updatedAt: "2026-12-14T09:00:00Z",
    status: "Todo",
    archivedAt: null,
    description: "Field notes",
    labels: [],
    comments: [{ id: randomUUID(), body: "Offline note" }],
    documents: [],
    attachments: [],
    stateHistory: [{ state: "Todo", startedAt: "2026-12-14T09:00:00Z" }],
    relations: { blockedBy: [] },
    priority: { value: 0 },
    ...overrides,
  }
}
