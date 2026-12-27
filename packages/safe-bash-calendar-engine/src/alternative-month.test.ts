import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone, parseDate } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC0");
const format = "%OB|%Ob|%Oh|%B|%b|%h|%Od";

// GNU libc 2.39 standalone names, ordinary names and alternative day digits.
for (const [locale, date, expected] of [
  ["C", "1970-01-01", "January|Jan|Jan|January|Jan|Jan|01"],
  ["C.UTF-8", "1970-01-01", "January|Jan|Jan|January|Jan|Jan|01"],
  ["pl_PL.UTF-8", "1970-01-01", "styczeń|sty|sty|stycznia|sty|sty|01"],
  ["pl_PL.UTF-8", "1970-12-01", "grudzień|gru|gru|grudnia|gru|gru|01"],
  ["ru_RU.UTF-8", "1970-05-01", "Май|май|май|мая|мая|мая|01"],
  ["ca_ES.UTF-8", "1970-01-01", "gener|gen.|gen.|de gener|de gen.|de gen.|01"],
  ["ca_AD.UTF-8", "1970-01-01", "gener|gen.|gen.|de gener|de gen.|de gen.|01"],
  ["fr_FR.UTF-8", "1970-01-01", "janvier|janv.|janv.|janvier|janv.|janv.|01"],
  ["ja_JP.UTF-8", "1970-01-01", "1月| 1月| 1月|1月| 1月| 1月|一"],
] as const) {
  test(`standalone month names in ${locale} on ${date}`, () => {
    const instant = parseDate(date, zone, () => 0n);
    const limits = settings({}).limits;
    assert.equal(formatDate(format, instant, zone, limits, locale), expected + "\n");
    assert.deepEqual(formatDate(new TextEncoder().encode(format), instant, zone, limits, locale),
      new TextEncoder().encode(expected + "\n"));
  });
}

test("standalone month names retain case, width and UTF-8 output limits", () => {
  assert.equal(formatDate("%^OB|%#Ob|%10OB", 0n, zone, settings({}).limits, "pl_PL.UTF-8"),
    "STYCZEŃ|STY|   styczeń\n");
  assert.equal(formatDate("%OB", 0n, zone, settings({ limits: { maxOutputBytes: 9 } }).limits, "pl_PL.UTF-8"), "styczeń\n");
  assert.throws(() => formatDate("%OB", 0n, zone, settings({ limits: { maxOutputBytes: 8 } }).limits, "pl_PL.UTF-8"), { code: "EFBIG" });
});
