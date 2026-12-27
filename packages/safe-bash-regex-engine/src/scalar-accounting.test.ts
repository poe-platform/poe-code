import assert from "node:assert/strict";
import { test } from "node:test";
import { EreLedger } from "./ere/limits.js";
import { compileEre } from "./ere/syntax.js";
import { prepareUtf8EreSubject } from "./ere/matcher.js";

// Recorded before changing scalar state allocation: limits count logical work.
const cases = [
  {"pattern": "world.*id=[0-9]+", "subject": "Résumé 東京 é🙂 κόσμος Привет world 界界 id=42", "result": {"start": 50, "end": 68}, "usage": {"patternBytes": 16, "subjectBytes": 68, "work": 2126, "states": 104, "allocationUnits": 4920, "captureBytes": 0, "captureSlots": 0}},
  {"pattern": "a*a*a*b", "subject": "éaaaaac", "usage": {"patternBytes": 7, "subjectBytes": 8, "work": 3217, "states": 253, "allocationUnits": 6412, "captureBytes": 0, "captureSlots": 0}},
  {"pattern": "a{1,3}a{2,4}b", "subject": "🙂aaaaaab", "result": {"start": 4, "end": 11}, "usage": {"patternBytes": 13, "subjectBytes": 11, "work": 551, "states": 47, "allocationUnits": 1191, "captureBytes": 0, "captureSlots": 0}},
  {"pattern": "a*|b*", "subject": "ébbb", "result": {"start": 0, "end": 0}, "usage": {"patternBytes": 5, "subjectBytes": 5, "work": 88, "states": 8, "allocationUnits": 277, "captureBytes": 0, "captureSlots": 0}},
  {"pattern": "(a|aa)*b", "subject": "🙂aaaab", "result": {"start": 4, "end": 9}, "usage": {"patternBytes": 8, "subjectBytes": 9, "work": 343, "states": 118, "allocationUnits": 1507, "captureBytes": 0, "captureSlots": 0}},
  {"pattern": "[^x]+x", "subject": "😀😁x", "result": {"start": 0, "end": 9}, "usage": {"patternBytes": 6, "subjectBytes": 9, "work": 270, "states": 11, "allocationUnits": 522, "captureBytes": 0, "captureSlots": 0}}
] as const;

for (const entry of cases) test(`scalar matching retains exact accounting: ${entry.pattern}`, async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const program = await compileEre(entry.pattern, ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true, true);
  const search = (await prepareUtf8EreSubject(Buffer.from(entry.subject), ledger, undefined, false, false, true))(program);
  assert.deepEqual(await search(0), "result" in entry ? entry.result : undefined);
  assert.deepEqual(ledger.usage, entry.usage);
});

for (const resource of ["work", "states", "allocationUnits"] as const) test(`scalar matching retains the ${resource} boundary`, async () => {
  const entry = cases[0];
  for (const adjustment of [-1, 0]) {
    const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity }, { [resource]: entry.usage[resource] + adjustment });
    const program = await compileEre(entry.pattern, ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true, true);
    const search = (await prepareUtf8EreSubject(Buffer.from(entry.subject), ledger, undefined, false, false, true))(program);
    if (adjustment < 0) await assert.rejects(search(0), new RegExp(resource));
    else assert.deepEqual(await search(0), entry.result);
  }
});

test("scalar traversal preserves the cancellation checkpoint and consumed work", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const program = await compileEre("a*a*a*b", ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true, true);
  const reason = new Error("stop scalar traversal");
  let checks = 0;
  const signal = { get aborted() { return ++checks > 1000; }, reason } as AbortSignal;
  const search = (await prepareUtf8EreSubject(Buffer.from("éaaaaac"), ledger, signal, false, false, true))(program);
  await assert.rejects(search(0), error => error === reason);
  assert.equal(checks, 1001);
  assert.deepEqual(ledger.usage, { patternBytes: 7, subjectBytes: 8, work: 1409, states: 108, allocationUnits: 2824, captureBytes: 0, captureSlots: 0 });
});
