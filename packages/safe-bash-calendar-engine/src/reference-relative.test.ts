import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

// Recorded GNU Touch 9.4 reference-relative timestamps, including all nine digits.
for (const [timezone, reference, input, expected] of [
  ["America/New_York", 1709996400123456789n, "1 day", 1710082800123456789n],
  ["America/New_York", 1730563200987654321n, "1 day", 1730649600987654321n],
  ["America/New_York", 1709996400123456789n, "1 month", 1712674800123456789n],
  ["America/New_York", 1730563200987654321n, "1 month", 1733155200987654321n],
  ["America/New_York", 1709996400123456789n, "1 year", 1741532400123456789n],
  ["America/New_York", 1730563200987654321n, "1 year", 1762099200987654321n],
  ["Europe/Warsaw", 1711796400123456789n, "1 day", 1711882800123456789n],
  ["Australia/Lord_Howe", 1728090000123456789n, "1 day", 1728176400123456789n],
  ["Australia/Lord_Howe", 1712365200987654321n, "1 day", 1712451600987654321n],
  ["Asia/Tokyo", 1706715000123456789n, "1 month", 1709220600123456789n],
  ["Asia/Tokyo", 1709220600987654321n, "1 month", 1711899000987654321n],
] as const) {
  test(`reference-relative ${input} from ${reference} in ${timezone}`, () => {
    assert.equal(parseDate(input, new TimeZone(timezone), () => reference), expected);
  });
}

test("explicit civil dates retain destination DST and the first occurrence of a fold", () => {
  const zone = new TimeZone("America/New_York");
  const now = () => 1709996400123456789n;
  assert.equal(parseDate("2024-03-09 12:00:00 1 day", zone, now), 1710086400000000000n);
  assert.equal(parseDate("2024-11-03 01:30:00", zone, now), 1730611800000000000n);
  assert.equal(parseDate("2024-11-02 01:30:00 1 day", zone, now), 1730611800000000000n);
  assert.throws(() => parseDate("2024-03-10 02:30:00", zone, now), /nonexistent local time/);
});
