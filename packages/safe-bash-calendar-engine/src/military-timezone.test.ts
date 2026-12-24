import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

// Recorded GNU date output; B/L/N/T/X/Z are coreutils 9.7 date/mtz1..mtz6.
for (const [suffix, expected] of [
  ["A", "08:00:00"], ["B", "07:00:00"], ["I", "00:00:00"],
  ["K", "23:00:00"], ["L", "22:00:00"], ["M", "21:00:00"],
  ["N", "10:00:00"], ["T", "16:00:00"], ["X", "20:00:00"],
  ["Y", "21:00:00"], ["Z", "09:00:00"], ["b", "07:00:00"],
  ["B DST", "06:00:00"], ["Z DST", "08:00:00"],
] as const) {
  test(`GNU military date timezone: ${suffix}`, () => {
    const zone = new TimeZone("UTC0");
    const instant = parseDate(`09:00${suffix}`, zone, () => 0n);
    assert.equal(formatDate("%T", instant, zone, settings({}).limits), `${expected}\n`);
  });
}

for (const suffix of ["J", "j"]) {
  test(`${suffix} uses the supplied local timezone`, () => {
    assert.equal(parseDate(`2024-01-05 09:00${suffix}`, new TimeZone("EST5"), () => 0n),
      1704463200000000000n);
  });
}

for (const suffix of ["JJ", "BB", "J DST", "B DST DST", "B extra"]) {
  test(`reject invalid military date timezone: ${suffix}`, () => {
    assert.throws(() => parseDate(`09:00${suffix}`, new TimeZone("UTC0"), () => 0n));
  });
}
