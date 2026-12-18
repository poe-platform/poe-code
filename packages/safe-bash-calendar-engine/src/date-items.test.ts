import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

const zone = new TimeZone("UTC");
const now = () => 1704458096123000000n; // Friday, 2024-01-05 12:34:56.123 UTC.

// GNU coreutils 9.4 date outputs, recorded with TZ=UTC.
for (const [input, expected] of [
  ["2024-01-05 (note)", "2024-01-05T00:00:00Z"],
  ["(outer (inner)) 2024-01-05 1234", "2024-01-05T12:34:00Z"],
  ["2024(comment)-01-05", "2024-01-05T00:00:00Z"],
  ["2024-01-05 (unterminated", "2024-01-05T00:00:00Z"],
  ["2024-01-05 123", "2024-01-05T01:23:00Z"],
  ["12:34 2024-01-05", "2024-01-05T12:34:00Z"],
  ["UTC 2024-01-05 12:34", "2024-01-05T12:34:00Z"],
  ["2024-01-05 12:34 Fri.", "2024-01-05T12:34:00Z"],
  ["1 day 2024-01-05 12:34", "2024-01-06T12:34:00Z"],
  ["2024-01-05 1 day 12:34 2 hours", "2024-01-06T14:34:00Z"],
  ["2024-01-05 12:34 2 hours UTC", "2024-01-05T14:34:00Z"],
  ["Jan 5 12:34 2024", "2024-01-05T12:34:00Z"],
  ['TZ="EST5EDT,M3.2.0,M11.1.0" 2024-07-05 12:00', "2024-07-05T16:00:00Z"],
  ["2024-01-05 12:34", "2024-01-05T12:34:00Z"],
] as const) {
  test(`date items: ${input}`, () => {
    assert.equal(parseDate(input, zone, now), BigInt(Date.parse(expected)) * 1000000n);
  });
}

// GNU ordinals count weekday occurrences; a matching day advances one full week
// for first/next, while a bare weekday includes today. "second" is a time unit.
for (const [input, expected] of [
  ["Fri", "2024-01-05T00:00:00Z"],
  ["first Fri", "2024-01-12T00:00:00Z"],
  ["third monday", "2024-01-22T00:00:00Z"],
  ["third Fri", "2024-01-26T00:00:00Z"],
  ["2 monday", "2024-01-15T00:00:00Z"],
  ["0 monday", "2024-01-08T00:00:00Z"],
  ["second monday", "2024-01-08T00:00:01Z"],
  ["12:34 third monday UTC", "2024-01-22T12:34:00Z"],
] as const) {
  test(`weekday item: ${input}`, () => {
    assert.equal(parseDate(input, zone, now), BigInt(Date.parse(expected)) * 1000000n);
  });
}

test("date item ordering preserves source timezone and nanoseconds across DST", () => {
  assert.equal(parseDate('TZ="America/New_York" 1 day 12:00:00.123456789 2024-03-09', zone, now),
    1710086400123456789n);
  assert.equal(zone.fields(0n).offset, 0);
});

test("nested date comments do not consume the JavaScript stack", () => {
  assert.equal(parseDate(`2024-01-05 ${"(".repeat(8192)}note${")".repeat(8192)} 1234`, zone, now),
    1704458040000000000n);
});

test("malformed month tokens retain the invalid-date diagnostic", () => {
  assert.throws(() => parseDate("Sep.. 5 2024", zone, now), /unsupported or invalid date/);
});

for (const input of [
  "2024-01-05 )", "2024-01-05 12(comment)34", "2024-01-05 2400", "2024-01-05 1260",
  "12:34 2024-02-30", "12:34 2024-01-05 13:00", "2024-01-05 UTC EST", "Fri Mon",
  "2024-01-05 2024-01-06", "thirdly monday", "99999999999999999 monday",
]) {
  test(`reject invalid date items: ${input}`, () => {
    assert.throws(() => parseDate(input, zone, now));
  });
}
