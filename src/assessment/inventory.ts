import { compare, measure, observationsFor } from "./evidence.ts";
import type { Comparison, ObjectRecord, Observation, Retraction } from "./evidence.ts";
import type { View } from "../optics/geometry.ts";

export type PlateQuery = {
  objectId: string;
  anchorId?: string;
  view?: View;
  quality?: "measurable" | "visual";
  source?: Observation["media"]["location"];
  from?: number;
  through?: number;
  text?: string;
};

export type ObservationPlate = {
  item: Observation;
  anchor: string;
  lengthMm: number | null;
  status: "measurable" | "visual";
  reason: string | null;
  retraction: Retraction | null;
  temporalRank: number;
};
export type AnchorReview = {
  id: string;
  label: string;
  total: number;
  measured: number;
  retracted: number;
  newest?: ObservationPlate;
  earlier?: ObservationPlate;
  comparison: Comparison;
  views: { view: View; count: number; mostRecent: number }[];
};

function lexicalTerms(value = "") {
  return value.toLowerCase().trim().split(/\s+/).filter(Boolean);
}

function meetsQuery(row: ObservationPlate, query: PlateQuery, terms: readonly string[]) {
  const item = row.item;
  if (query.anchorId && item.anchorId !== query.anchorId) return false;
  if (query.view && item.view !== query.view) return false;
  if (query.quality && row.status !== query.quality) return false;
  if (query.source && item.media.location !== query.source) return false;
  if (query.from !== undefined && item.capturedAt < query.from) return false;
  if (query.through !== undefined && item.capturedAt > query.through) return false;
  const content = [item.id, row.anchor, item.note, item.view, item.media.location, row.reason ?? "",
    row.retraction ? `withdrawn ${row.retraction.reason}` : ""]
    .join(" ").toLowerCase();
  return terms.every((term) => content.includes(term));
}

function plate(item: Observation, anchor: string, index: number): ObservationPlate {
  const answer = measure(item);
  return {
    item, anchor, temporalRank: index + 1,
    lengthMm: answer.millimeters,
    status: answer.millimeters === null ? "visual" : "measurable",
    reason: answer.issue ?? (answer.millimeters === null ? "missing-trace" : null),
    retraction: item.retraction ?? null,
  };
}

function rollup(rows: readonly ObservationPlate[]): AnchorReview["views"] {
  const byView = new Map<View, AnchorReview["views"][number]>();
  for (const row of rows) {
    const type = row.item.view;
    let aggregate = byView.get(type);
    if (!aggregate) {
      aggregate = { view: type, count: 0, mostRecent: row.item.capturedAt };
      byView.set(type, aggregate);
    }
    aggregate.count++;
    aggregate.mostRecent = Math.max(aggregate.mostRecent, row.item.capturedAt);
  }
  return [...byView.values()].sort((a, b) => b.mostRecent - a.mostRecent || a.view.localeCompare(b.view));
}

export function plateInventory(object: ObjectRecord, evidence: readonly Observation[], query: PlateQuery) {
  if (query.objectId !== object.id) throw new Error("The selected observation filter belongs to another object.");
  if (query.anchorId && !object.anchors.some((anchor) => anchor.id === query.anchorId)) {
    throw new Error("Unknown inspection point.");
  }
  if (query.from !== undefined && !Number.isFinite(query.from) || query.through !== undefined && !Number.isFinite(query.through)) {
    throw new Error("Enter valid evidence dates.");
  }
  if (query.from !== undefined && query.through !== undefined && query.from > query.through) {
    throw new Error("The first evidence date follows the last.");
  }
  const terms = lexicalTerms(query.text);
  const all: ObservationPlate[] = [];
  const anchors: AnchorReview[] = [];
  for (const anchor of object.anchors) {
    const rows = observationsFor(evidence, object.id, anchor.id, { includeRetracted: true })
      .map((item, i) => plate(item, anchor.label, i));
    const current = rows.filter((row) => !row.retraction);
    all.push(...rows);
    anchors.push({
      id: anchor.id, label: anchor.label, total: current.length,
      measured: current.filter((row) => row.status === "measurable").length,
      retracted: rows.length - current.length,
      newest: current[0], earlier: current[1],
      comparison: compare(current[1]?.item, current[0]?.item),
      views: rollup(current),
    });
  }
  const filtered = all.filter((row) => meetsQuery(row, query, terms))
    .sort((a, b) => b.item.capturedAt - a.item.capturedAt || a.item.id.localeCompare(b.item.id, "en", { numeric: true }));
  const usable = all.filter((row) => !row.retraction);
  return {
    objectId: object.id, anchors, observations: filtered,
    total: usable.length, measurable: usable.filter((row) => row.status === "measurable").length,
    visual: usable.filter((row) => row.status === "visual").length,
    retracted: all.length - usable.length,
  };
}
