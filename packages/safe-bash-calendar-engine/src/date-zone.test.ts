import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

test("ambiguous New York date selects the first occurrence", () => {
  const zone = new TimeZone("America/New_York");
  const instant = parseDate("2024-11-03 01:30", zone, () => 0n);
  assert.equal(formatDate("%s %Z", instant, zone, settings({}).limits), "1730611800 EDT\n");
});

for (const [input, format, expected] of [
  ["2024-01-05 10:20:30 EST", "%FT%T", "2024-01-05T15:20:30"],
  ["2024-01-05 10:20:30 PDT", "%FT%T", "2024-01-05T17:20:30"],
  ["2024-01-05 10:20:30 CET", "%FT%T", "2024-01-05T09:20:30"],
  ["2024-01-05 10:20:30 UTC+2", "%FT%T", "2024-01-05T08:20:30"],
  ["05 Jan 2024 10:20:30 EST", "%s", "1704468030"],
  ["2024-07-05 10:20:30 EST", "%FT%T", "2024-07-05T15:20:30"],
  ["2024-01-05 10:20:30 JST", "%FT%T", "2024-01-05T01:20:30"],
  ["2024-01-05 10:20:30 UTC-5:30", "%FT%T", "2024-01-05T15:50:30"],
  ["05 Jan 2024 10:20:30 GMT+02", "%FT%T", "2024-01-05T08:20:30"],
  ["2024-01-05 10:20:30 +0230", "%FT%T", "2024-01-05T07:50:30"]
] as const) {
  test(`absolute date zone: ${input}`, () => {
    const instant = parseDate(input, new TimeZone("UTC"), () => 0n);
    assert.equal(formatDate(format, instant, new TimeZone("UTC"), settings({}).limits), `${expected}\n`);
  });
}

for (const suffix of ["UNKNOWN", "UTC+24", "UTC+2:60", "UTC+", "UTC+200"]) {
  test(`reject invalid date zone ${suffix}`, () => {
    assert.throws(() => parseDate(`2024-01-05 10:20:30 ${suffix}`, new TimeZone("UTC"), () => 0n));
  });
}

// GNU coreutils 9.7 date/1, with the original recorded output.
test("GNU date accepts a single-digit zero timezone", () => {
  const zone = new TimeZone("UTC0");
  const instant = parseDate("1997-01-19 08:17:48 +0", zone, () => 0n);
  assert.equal(formatDate("%% %a %A %b %B", instant, zone, settings({}).limits), "% Sun Sunday Jan January\n");
});

for (const [offset, expected] of [
  ["+0", "1997-01-19T08:17:48"],
  ["+1", "1997-01-19T07:17:48"],
  ["-1", "1997-01-19T09:17:48"],
  ["+9", "1997-01-18T23:17:48"],
  ["+01", "1997-01-19T07:17:48"],
  ["-01", "1997-01-19T09:17:48"],
  ["+0130", "1997-01-19T06:47:48"],
  ["+01:30", "1997-01-19T06:47:48"],
  ["+1:30", "1997-01-19T06:47:48"],
] as const) {
  test(`numeric date timezone ${offset} with spaced and ISO-adjacent time`, () => {
    const zone = new TimeZone("UTC0");
    for (const input of [`1997-01-19 08:17:48 ${offset}`, `1997-01-19T08:17:48${offset}`]) {
      const instant = parseDate(input, zone, () => 0n);
      assert.equal(formatDate("%FT%T", instant, zone, settings({}).limits), `${expected}\n`, input);
    }
  });
}

for (const offset of ["+25", "-25", "+01:99", "+1:99", "+1:30:99", "+1x", "+1 UTC"]) {
  test(`reject invalid numeric date timezone ${offset}`, () => {
    assert.throws(() => parseDate(`1997-01-19 08:17:48 ${offset}`, new TimeZone("UTC0"), () => 0n));
  });
}
