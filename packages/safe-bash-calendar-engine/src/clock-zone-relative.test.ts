import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

// Recorded GNU coreutils 9.4 and 9.10 results with LC_ALL=C and TZ=UTC.
for (const [input, expected] of [
  ["2024-01-15 12:00:00 +1 day", "2024-01-16 11:00:00 1705402800\n"],
  ["2024-01-15 12:00:00 UTC +1 day", "2024-01-16 12:00:00 1705406400\n"],
  ["2024-01-15 12:00:00 +2 day", "2024-01-16 10:00:00 1705399200\n"],
  ["2024-01-15 12:00:00 UTC +2 day", "2024-01-17 12:00:00 1705492800\n"],
  ["2024-01-15 12:00:00 -2 day", "2024-01-16 14:00:00 1705413600\n"],
  ["2024-01-15 12:00:00 UTC -2 day", "2024-01-13 12:00:00 1705147200\n"],
  ["2024-01-15 12:00:00 +1 month", "2024-02-15 11:00:00 1707994800\n"],
  ["2024-01-15 12:00:00 UTC +1 month", "2024-02-15 12:00:00 1707998400\n"],
  ["2024-01-15 12:00:00 +2 month", "2024-02-15 10:00:00 1707991200\n"],
  ["2024-01-15 12:00:00 UTC +2 month", "2024-03-15 12:00:00 1710504000\n"],
  ["2024-01-15 12:00:00 -2 month", "2024-02-15 14:00:00 1708005600\n"],
  ["2024-01-15 12:00:00 UTC -2 month", "2023-11-15 12:00:00 1700049600\n"],
  ["2024-01-15 12:00:00 +1 hour", "2024-01-15 12:00:00 1705320000\n"],
  ["2024-01-15 12:00:00 UTC +1 hour", "2024-01-15 13:00:00 1705323600\n"],
  ["2024-01-15 12:00:00 +2 hour", "2024-01-15 11:00:00 1705316400\n"],
  ["2024-01-15 12:00:00 UTC +2 hour", "2024-01-15 14:00:00 1705327200\n"],
  ["2024-01-15 12:00:00 -2 hour", "2024-01-15 15:00:00 1705330800\n"],
  ["2024-01-15 12:00:00 UTC -2 hour", "2024-01-15 10:00:00 1705312800\n"],
  ["2024-01-15 12:00:00 +1 year", "2025-01-15 11:00:00 1736938800\n"],
  ["2024-01-15 12:00:00 UTC +1 year", "2025-01-15 12:00:00 1736942400\n"],
  ["2024-01-15 12:00:00 +2 year", "2025-01-15 10:00:00 1736935200\n"],
  ["2024-01-15 12:00:00 UTC +2 year", "2026-01-15 12:00:00 1768478400\n"],
  ["2024-01-15 12:00:00 -2 year", "2025-01-15 14:00:00 1736949600\n"],
  ["2024-01-15 12:00:00 UTC -2 year", "2022-01-15 12:00:00 1642248000\n"],
  ["2024-01-15 12:00:00 2 days", "2024-01-17 12:00:00 1705492800\n"],
  ["2024-01-15 +2 days", "2024-01-17 00:00:00 1705449600\n"],
  ["2024-01-15 12:00:00 +0200 2 days", "2024-01-17 10:00:00 1705485600\n"],
  ["2024-01-15 12:00:00 +02:00 2 days", "2024-01-17 10:00:00 1705485600\n"],
  ["2024-01-15 12:00:00 +2", "2024-01-15 10:00:00 1705312800\n"],
] as const) {
  test(`numeric clock-zone precedence: ${input}`, () => {
    const seconds = expected.trim().split(" ").at(-1)!;
    assert.equal(parseDate(input, new TimeZone("UTC"), () => 0n), BigInt(seconds) * 1000000000n);
  });
}

// GNU date also accepts short clocks, fractional seconds and spaced signs.
for (const [input, expected] of [
  ["2024-01-15 12:00 +2 day", 1705399200000000000n],
  ["2024-01-15T12:00:00.123456789 +2 day", 1705399200123456789n],
  ["2024-01-15 12:00:00 + 2 day", 1705399200000000000n],
  ["2024-01-15 12:00:00 +0200 day", 1705399200000000000n],
  ["2024-01-15 12:00:00 1 day +2 hours", 1705413600000000000n],
  ["2024-01-15 12:00 PM +2 day", 1705492800000000000n],
] as const) {
  test(`clock-zone token boundaries: ${input}`, () => {
    assert.equal(parseDate(input, new TimeZone("UTC"), () => 0n), expected);
  });
}

test("clock-zone relative parsing preserves budget cancellation", () => {
  const reason = { exhausted: true };
  let calls = 0;
  assert.throws(() => parseDate("2024-01-15 12:00:00 +2 day 1 hour", new TimeZone("UTC"), () => 0n,
    () => { if (++calls === 3) throw reason; }), error => error === reason);
  assert.equal(calls, 3);
});

test("clock-zone precedence handles bounded long whitespace and invalid offsets", () => {
  const zone = new TimeZone("UTC");
  const whitespace = " ".repeat(4096);
  assert.equal(parseDate(`2024-01-15 12:00:00${whitespace}+${whitespace}2 day`, zone, () => 0n), 1705399200000000000n);
  assert.throws(() => parseDate("2024-01-15 12:00:00 +25 day", zone, () => 0n), /invalid UTC offset/);
});
