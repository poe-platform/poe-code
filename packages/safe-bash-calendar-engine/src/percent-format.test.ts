import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC");
const limits = settings({}).limits;

// Recorded with GNU coreutils date 9.4: date -u -d @0 +FORMAT.
for (const [format, expected] of [
  ["%%", "%"], ["%-%", "%-%"], ["%_%", "%_%"], ["%0%", "%0%"],
  ["%^%", "%^%"], ["%#%", "%#%"], ["%2%", "%2%"], ["%5%", "   %5%"],
  ["%10%", "       %10%"], ["%-5%", "%-5%"], ["%05%", "00%05%"],
  ["%_5%", "  %_5%"], ["%^05%", "0%^05%"], ["%E%", "%E%"],
  ["%O%", "%O%"], ["%5E%", "  %5E%"], ["%%%5%", "%   %5%"],
] as const) {
  test(`date formats percent directive ${format}`, () => {
    assert.equal(formatDate(format, 0n, zone, limits), expected + "\n");
  });
}

test("modified percent literals retain width and UTF-8 output limits", () => {
  assert.equal(formatDate("é%5%", 0n, zone, settings({ limits: { maxOutputBytes: 9 } }).limits), "é   %5%\n");
  for (const limited of [
    { maxFormatWidth: 4 }, { maxOutputBytes: 8 },
  ]) assert.throws(() => formatDate("é%5%", 0n, zone, settings({ limits: limited }).limits), { code: "EFBIG" });
  assert.throws(() => formatDate("%1000000000%", 0n, zone,
    settings({ limits: { maxOutputBytes: 64 } }).limits), { code: "EFBIG" });
});

// GNU date's adjust_resolution/res_width rewrites exact %-N to the clock's
// decimal precision; explicit widths and escaped percent signs stay unchanged.
for (const [resolution, expected] of [
  [1, "120000000"], [1000, "120000"], [1_000_000, "120"], [20_000_000, "12"],
  [1_000_000_000, "120000000"],
] as const) {
  test(`%-N uses a ${resolution}ns clock resolution`, () => {
    assert.equal(formatDate("%-N|%N|%-9N|%%-N", 120000000n, zone, limits, "C", resolution),
      `${expected}|120000000|12|%-N\n`);
  });
}

test("the default date clock has millisecond resolution", () => {
  assert.equal(settings({}).clockResolutionNanoseconds, 1_000_000);
  assert.equal(formatDate("%-N", 120000000n, zone, limits), "120\n");
});

test("date rejects invalid clock resolutions", () => {
  for (const resolution of [0, -1, 0.5, NaN, Infinity, 1_000_000_001]) {
    assert.throws(() => settings({ clockResolutionNanoseconds: resolution }), RangeError);
  }
});
