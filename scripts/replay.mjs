import assert from "node:assert/strict";
import { compare } from "../src/assessment/evidence.ts";
import { inspectTransfer } from "../src/custody/transfer.ts";
import { sampleWorkbook } from "../src/journal/sample.ts";
import { openWorkbook } from "../src/journal/workbook.ts";

let record = null;
const storage = {
  getItem: async () => record,
  setItem: async (_key, value) => { record = value; },
};
const session = await openWorkbook(storage, sampleWorkbook);
const seeded = session.snapshot();
const historic = inspectTransfer(seeded.transfers[0], seeded.objects[0], seeded.observations, seeded.readings, seeded.notes, Date.now());
assert.equal(historic.rows[0].comparison.kind, "uncertain");
assert.equal(historic.rows[0].comparison.deltaMm, null);
assert.equal(historic.rows[0].departureId, "obs-2");
assert.deepEqual(historic.climate.flagged.map(entry => entry.reading.id), ["reading-8"]);
console.log("Glazed storage jar · historic transit");
console.log("Rim", historic.rows[0]);
console.log("Conditions outside limits", historic.climate.flagged.map(entry => entry.reading.location));
const [front, , , followup] = seeded.observations;
assert.equal(compare(front, followup).kind, "longer");
console.log("Front-on follow-up", compare(front, followup));
const { id, ...input } = followup;
const time = seeded.transfers[0].in.at + 60_000_000;
await session.submit({ kind: "observe", value: { ...input, capturedAt: time } });
await session.submit({ kind: "dispatch", value: { objectId: input.objectId, at: time, place: "North gallery" } });
await session.submit({ kind: "observe", value: { ...input, capturedAt: time + 1 } });
await session.submit({ kind: "receive", value: {
  objectId: input.objectId, at: time + 2, place: "Study store", transferId: session.snapshot().transfers.at(-1).id,
} });
const opened = (await openWorkbook(storage, sampleWorkbook)).snapshot();
const latest = inspectTransfer(opened.transfers.at(-1), opened.objects[0], opened.observations, opened.readings, opened.notes, Date.now());
assert.equal(latest.rows[0].comparison.kind, "stable");
assert.equal(latest.rows[0].departureId, "obs-11");
assert.equal(latest.rows[0].arrivalId, "obs-13");
console.log("Reopened receipt", latest.rows[0]);
await session.submit({ kind: "retract", value: {
  objectId: input.objectId, observationId: "obs-11",
  reason: "Photographed the foot ring instead of the rim.", at: time + 3,
} });
const current = session.snapshot();
const reviewed = inspectTransfer(current.transfers.at(-1), current.objects[0], current.observations, current.readings, current.notes, Date.now());
assert.equal(reviewed.rows[0].departureId, "obs-11");
assert.equal(reviewed.rows[0].departureRetraction.reason, "Photographed the foot ring instead of the rim.");
assert.equal(reviewed.rows[0].comparison.kind, "uncertain");
assert.equal(reviewed.rows[0].comparison.beforeMm, null);
console.log("Withdrawn dispatch basis", reviewed.rows[0]);
