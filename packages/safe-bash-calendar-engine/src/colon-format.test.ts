import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

// Original GNU coreutils 9.7 tests/date/date.pl tz-1 through tz-5wf.
for (const [zone, format, expected] of [
  ["XXX12:34:56", "%:::z", "-12:34:56"],
  ["XXX-12:34:56", "%:::z", "+12:34:56"],
  ["XXX-1:02:03", "%::z", "+01:02:03"],
  ["XXX-12", "%:::z", "+12"],
  ["XXX0:01", "%:z", "-00:01"],
  ["XXX0:01", "%8:z", "-0000:01"],
  ["XXX0:01", "%:8z", "%:8z"],
  // Recorded GNU outputs for neighboring malformed colon spellings.
  ["XXX0:01", "%::8z|%::::z|%:Y|%:_z|%:☃|%:", "%::8z|%::::z|%:Y|%:_z|%:☃|%:"],
  ["XXX0:01", "%:8z%:z", "%:8z-00:01"],
] as const) {
  test(`GNU colon format ${format} in ${zone}`, () => {
    assert.equal(formatDate(format, 0n, new TimeZone(zone), settings({}).limits), expected + "\n");
  });
}

test("literal colon directives retain output limits and cancellation", () => {
  const zone = new TimeZone("XXX0:01");
  assert.throws(() => formatDate("%:8z", 0n, zone,
    settings({ limits: { maxOutputBytes: 4 } }).limits), { code: "EFBIG" });
  assert.equal(formatDate("%:8z", 0n, zone,
    settings({ limits: { maxOutputBytes: 5 } }).limits), "%:8z\n");
  const cancelled = new Error("cancelled");
  let checks = 0;
  assert.throws(() => formatDate("%:8z".repeat(100), 0n, zone, settings({}).limits,
    "C", undefined, () => { if (++checks === 10) throw cancelled; }), error => error === cancelled);
});
