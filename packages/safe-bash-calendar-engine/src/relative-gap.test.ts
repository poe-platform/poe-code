import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

// Recorded GNU date 9.4 and 9.12 results; no native executable is needed.
for (const [timezone, input, expected] of [
  ["America/New_York", "2024-03-09 02:30:00.123456789 1 day", 1710055800123456789n],
  ["America/New_York", "2024-03-11 02:30:00.123456789 1 day ago", 1710055800123456789n],
  ["America/New_York", "2024-03-03 02:30 1 week", 1710055800000000000n],
  ["America/New_York", "2024-02-10 02:30 1 month", 1710055800000000000n],
  ["America/New_York", "2024-04-10 02:30 1 month ago", 1710055800000000000n],
  ["America/New_York", "2023-03-10 02:30 1 year", 1710055800000000000n],
  ["America/New_York", "2025-03-10 02:30 1 year ago", 1710055800000000000n],
  ["America/New_York", "2024-03-09 02:30 tomorrow", 1710055800000000000n],
  ["America/New_York", "2024-03-11 02:30 yesterday", 1710055800000000000n],
  ["Europe/London", "2024-03-30 01:30 1 day", 1711848600000000000n],
  ["Australia/Lord_Howe", "2024-10-05 02:15 1 day", 1728143100000000000n],
  ["Australia/Lord_Howe", "2024-11-06 02:15 1 month ago", 1728143100000000000n],
  ["Pacific/Apia", "2011-12-29 12:00 1 day", 1325282400000000000n],
  ["Pacific/Apia", "2011-12-31 12:00 1 day ago", 1325196000000000000n],
  ["Pacific/Apia", "2011-11-30 12:00 1 month", 1325282400000000000n],
  ["Pacific/Apia", "2012-01-30 12:00 1 month ago", 1325196000000000000n],
  ["EST5EDT,M3.2.0/2,M11.1.0/2", "2024-03-09 02:30 1 day", 1710055800000000000n],
  ["EST5EDT,M3.2.0/2,M11.1.0/2", "2024-03-11 02:30 1 day ago", 1710055800000000000n],
] as const) {
  test(`explicit relative gap: ${input} in ${timezone}`, () => {
    assert.equal(parseDate(input, new TimeZone(timezone), () => 0n), expected);
  });
}

for (const [timezone, input] of [
  ["America/New_York", "2024-03-10 02:30"],
  ["Europe/London", "2024-03-31 01:30"],
  ["Australia/Lord_Howe", "2024-10-06 02:15"],
  ["Pacific/Apia", "2011-12-30 12:00"],
  ["EST5EDT,M3.2.0/2,M11.1.0/2", "2024-03-10 02:30"],
] as const) {
  test(`invalid starting wall time stays rejected in ${timezone}`, () => {
    for (const suffix of ["", " 1 day"]) {
      assert.throws(() => parseDate(input + suffix, new TimeZone(timezone), () => 0n), /nonexistent local time/);
    }
  });
}

test("gap normalization preserves calendar days, fixed offsets, and elapsed suffixes", () => {
  const zone = new TimeZone("America/New_York");
  assert.equal(parseDate("2024-03-09 12:00 1 day", zone, () => 0n), 1710086400000000000n);
  assert.equal(parseDate("2024-03-11 12:00 1 day ago", zone, () => 0n), 1710086400000000000n);
  assert.equal(parseDate("2024-03-09 02:30 EST 1 day", zone, () => 0n), 1710055800000000000n);
  assert.equal(parseDate("2024-03-09 02:30:00.123456789 1 day 1 hour", zone, () => 0n), 1710059400123456789n);
});
