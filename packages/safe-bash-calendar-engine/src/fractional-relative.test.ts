import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC0");
const now = () => 123456700n;

test("GNU date/ns-relative preserves all nine relative fractional digits", () => {
  const instant = parseDate("1970-01-01 00:00:00.1234567 UTC +961062237.987654321 sec", zone, now);
  // Recorded GNU coreutils 9.7 date/ns-relative output.
  assert.equal(formatDate("%FT%T,%N%:z", instant, zone, settings({}).limits),
    "2000-06-15T09:43:58,111111021+00:00\n");
});

for (const [relative, expected] of [
  ["+0.876543301 seconds", 1000000001n],
  ["-0.123456701 second", -1n],
  ["+0.123456701 sec ago", -1n],
  ["-0.876543301 secs ago", 1000000001n],
  ["+ 0,876543301 SECOND", 1000000001n],
  ["- 0.123456701 seconds", -1n],
  ["1 seconds", 1123456700n],
  ["0.0000000009 sec", 123456700n],
  ["-0.0000000009 sec", 123456699n],
  ["-0.0000000009 sec ago", 123456701n],
] as const) {
  test(`fractional relative seconds: ${relative}`, () => {
    assert.equal(parseDate(`1970-01-01 00:00:00.1234567 UTC ${relative}`, zone, now), expected);
    assert.equal(parseDate(relative, zone, now), expected);
  });
}

test("fractional seconds combine with calendar items and retain their budget checks", () => {
  assert.equal(parseDate("1970-01-01 00:00:00.999999999 UTC 1 day 0.000000001 sec", zone, now), 86401000000000n);
  assert.equal(parseDate("0.5sec+0.5sec", zone, now), 1123456700n);
  const reason = { exhausted: true };
  let calls = 0;
  assert.throws(() => parseDate("0.5 sec 0.5 sec", zone, now, () => {
    if (++calls === 3) throw reason;
  }), error => error === reason);
  assert.equal(calls, 3);
});

for (const relative of ["1.5 minutes", "1.0 days", ".5 sec", "1. sec", "1e2 sec", "1.2.3 sec", "1.5 sec junk", "999999999999999.1 sec", "8640000000000.000000001 sec"]) {
  test(`invalid fractional relative seconds: ${relative}`, () => {
    assert.throws(() => parseDate(relative, zone, now));
  });
}
