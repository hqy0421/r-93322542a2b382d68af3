import { test } from "node:test";
import assert from "node:assert/strict";
import { measure, observationsFor } from "../src/assessment/evidence.ts";
import { comparisonSeries } from "../src/assessment/comparisons.ts";
import { plateInventory } from "../src/assessment/inventory.ts";
import { beginRound, noteRoundInspection, viewRound } from "../src/assessment/rounds.ts";
import { inspectTransfer } from "../src/custody/transfer.ts";
import { needsReview, transferInventory } from "../src/custody/inventory.ts";
import { dossierText, inspectionDocument } from "../src/custody/dossier.ts";
import { sampleTime, sampleWorkbook } from "../src/journal/sample.ts";
import { openWorkbook } from "../src/journal/workbook.ts";

const hour = 3_600_000;
const reason = "Photographed the foot ring instead of the rim.";

function memory() {
  let raw = null;
  return {
    async getItem() { return raw; },
    async setItem(key, value) { raw = value; },
  };
}

async function retractedSession() {
  const storage = memory();
  const session = await openWorkbook(storage, sampleWorkbook);
  await session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-2", reason, at: sampleTime + 3 * hour } });
  return { session, storage };
}

test("withdrawal records the reason on one observation only, even when photos share an image", async () => {
  const { session, storage } = await retractedSession();
  const book = session.snapshot();
  const [first, second] = book.observations;
  assert.equal(first.media.ref, second.media.ref, "seeded observations share the original image");
  assert.deepEqual(second.retraction, { at: sampleTime + 3 * hour, reason });
  assert.equal(first.retraction, undefined, "the sibling observation on the same image stays available");
  assert.ok(measure(first).millimeters !== null);
  const reopened = (await openWorkbook(storage, sampleWorkbook)).snapshot();
  assert.deepEqual(reopened.observations[1].retraction, { at: sampleTime + 3 * hour, reason });
});

test("withdrawal validates the target, the reason and the time", async () => {
  const session = await openWorkbook(memory(), sampleWorkbook);
  const at = sampleTime + 3 * hour;
  await assert.rejects(
    session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-2", reason: " ", at } }),
    /withdrawal reason/,
  );
  await assert.rejects(
    session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-2", reason: "x".repeat(301), at } }),
    /withdrawal reason/,
  );
  await assert.rejects(
    session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-2", reason, at: Number.NaN } }),
    /valid time/,
  );
  await assert.rejects(
    session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-99", reason, at } }),
    /not found/,
  );
  await assert.rejects(
    session.submit({ kind: "retract", value: { objectId: "plate", observationId: "obs-2", reason, at } }),
    /not found/,
  );
  await session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-2", reason, at } });
  await assert.rejects(
    session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-2", reason, at } }),
    /already been withdrawn/,
  );
});

test("current re-inspection and new checkpoints bypass withdrawn evidence", async () => {
  const { session } = await retractedSession();
  const book = session.snapshot();
  assert.deepEqual(
    observationsFor(book.observations, "vessel", "rim").map(row => row.id),
    ["obs-4", "obs-3", "obs-1"],
  );
  assert.deepEqual(
    observationsFor(book.observations, "vessel", "rim", { includeRetracted: true }).map(row => row.id),
    ["obs-4", "obs-3", "obs-2", "obs-1"],
  );
  const series = comparisonSeries(book.objects[0], book.observations, "rim");
  assert.equal(series.count, 3);
  assert.deepEqual(series.pairs.map(row => [row.before.id, row.after.id]), [["obs-3", "obs-4"], ["obs-1", "obs-3"]]);
  const dispatched = await session.submit({ kind: "dispatch", value: { objectId: "vessel", at: sampleTime + 2 * hour, place: "Study store" } });
  const checkpoint = dispatched.transfers.at(-1).out;
  assert.deepEqual(checkpoint.evidence, [
    { anchorId: "rim", observationId: "obs-1" },
    { anchorId: "foot", observationId: null },
  ], "a new dispatch falls back to the earlier available photo instead of the withdrawn one");
});

test("a signed transfer keeps the withdrawn reference, the reason, and reports no comparable evidence", async () => {
  const { session } = await retractedSession();
  const book = session.snapshot();
  const jar = book.objects[0];
  const result = inspectTransfer(book.transfers[0], jar, book.observations, book.readings, book.notes, Infinity);
  const [rim] = result.rows;
  assert.equal(rim.departureId, "obs-2", "the signed reference is kept");
  assert.deepEqual(rim.departureRetraction, { at: sampleTime + 3 * hour, reason });
  assert.equal(rim.arrivalId, "obs-3");
  assert.equal(rim.arrivalRetraction, null);
  assert.equal(rim.comparison.kind, "uncertain");
  assert.deepEqual(rim.comparison.reasons, ["missing-observation"]);
  assert.equal(rim.comparison.beforeMm, null, "the earlier measurable photo is not substituted");

  const register = transferInventory({
    object: jar, transfers: book.transfers, observations: book.observations,
    readings: book.readings, notes: book.notes, now: sampleTime + 12 * hour,
  });
  assert.deepEqual(register.rows[0].retractedAnchors, ["rim"]);
  assert.ok(needsReview(register.rows[0]));

  const document = inspectionDocument(jar, book.transfers[0], book.observations, book.readings, book.notes, Infinity);
  assert.equal(document.rows[0].departure, "obs-2");
  const text = dossierText(document);
  assert.match(text, /Rim: obs-2 → obs-3 · uncertain/);
  assert.match(text, /Dispatch evidence obs-2 withdrawn — Photographed the foot ring instead of the rim\./);
  assert.match(text, /No comparable dispatch evidence for this point\./);
});

test("withdrawn receipt evidence is reported symmetrically at arrival", async () => {
  const { session } = await retractedSession();
  await session.submit({ kind: "retract", value: { objectId: "vessel", observationId: "obs-3", reason, at: sampleTime + 7 * hour } });
  const book = session.snapshot();
  const result = inspectTransfer(book.transfers[0], book.objects[0], book.observations, book.readings, book.notes, Infinity);
  const [rim] = result.rows;
  assert.equal(rim.arrivalId, "obs-3");
  assert.deepEqual(rim.arrivalRetraction, { at: sampleTime + 7 * hour, reason });
  assert.equal(rim.comparison.kind, "uncertain");
  const document = inspectionDocument(book.objects[0], book.transfers[0], book.observations, book.readings, book.notes, Infinity);
  assert.match(dossierText(document), /No comparable receipt evidence for this point\./);
});

test("the photo library lists withdrawn evidence flagged while counts reflect availability", async () => {
  const { session } = await retractedSession();
  const book = session.snapshot();
  const jar = book.objects[0];
  const result = plateInventory(jar, book.observations, { objectId: jar.id });
  const rim = result.anchors.find(row => row.id === "rim");
  assert.equal(rim.total, 3);
  assert.equal(rim.retracted, 1);
  assert.equal(rim.newest.item.id, "obs-4");
  assert.equal(result.retracted, 1);
  const plate = result.observations.find(row => row.item.id === "obs-2");
  assert.deepEqual(plate.retraction, { at: sampleTime + 3 * hour, reason });
  const found = plateInventory(jar, book.observations, { objectId: jar.id, text: "withdrawn foot" });
  assert.deepEqual(found.observations.map(row => row.item.id), ["obs-2"]);
});

test("rounds cannot attach withdrawn photos but keep recorded visits readable", async () => {
  const { session } = await retractedSession();
  const book = session.snapshot();
  const jar = book.objects[0];
  const round = beginRound(jar, "round-1", { label: "Morning", operator: "Keeper", when: sampleTime + 9 * hour, anchors: ["rim"] });
  assert.throws(
    () => noteRoundInspection(round, book.observations, {
      anchorId: "rim", observationId: "obs-2", note: "n", at: sampleTime + 10 * hour, operator: "Keeper",
    }),
    /withdrawn photograph/,
  );
  const visited = noteRoundInspection(round, book.observations, {
    anchorId: "rim", observationId: "obs-4", note: "Front follow-up checked", at: sampleTime + 10 * hour, operator: "Keeper",
  });
  const pending = viewRound(visited, jar, book.observations);
  assert.deepEqual(pending.points[0].state, "complete");
  const after = (await session.submit({
    kind: "retract", value: { objectId: "vessel", observationId: "obs-4", reason: "Mount shadow covered the crack.", at: sampleTime + 11 * hour },
  })).observations;
  const view = viewRound(visited, jar, after);
  assert.equal(view.points[0].state, "complete", "the recorded visit keeps its original reference");
  assert.equal(view.points[0].observation.id, "obs-4");
  assert.equal(view.points[0].observation.retraction.reason, "Mount shadow covered the crack.");
  assert.equal(view.points[0].comparison, undefined, "no comparison is built on withdrawn evidence");
  const open = viewRound(beginRound(jar, "round-2", { label: "Midday", operator: "Keeper", when: sampleTime + 12 * hour, anchors: ["rim"] }), jar, after);
  assert.deepEqual(open.points[0].alternatives.map(row => row.id), ["obs-3", "obs-1"]);
});
