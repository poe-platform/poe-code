import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

// Recorded with GNU coreutils 9.4 date, TZ=UTC, +%s.%N.
for (const [input, expected] of [
  ['TZ="America/New_York" 2024-01-05 12:00', 1704474000000000000n],
  ['TZ="America/New_York" 2024-07-05 12:00:00.123456789', 1720195200123456789n],
  ['TZ="America/New_York" 2024-01-05 12:00 UTC', 1704456000000000000n],
  ['TZ="America/New_York" 2024-03-09 12:00 1 day', 1710086400000000000n],
  ['TZ="America/New_York"2024-01-05 12:00', 1704474000000000000n],
  ['TZ="" 2024-01-05 12:00', 1704456000000000000n],
  ['TZ="America/New_York" @0', 0n],
  ['2024-01-05 12:00', 1704456000000000000n],
] as const) {
  test(`embedded date timezone: ${input}`, () => {
    const zone = new TimeZone("UTC");
    assert.equal(parseDate(input, zone, () => 0n), expected);
    assert.equal(zone.fields(0n).offset, 0);
  });
}

test("embedded timezone supplies the current local day for weekday and time expressions", () => {
  const now = () => 1704412800000000000n; // Friday in UTC, Thursday in New York.
  const zone = new TimeZone("UTC");
  assert.equal(parseDate('TZ="America/New_York" next Friday 12:00', zone, now), 1704474000000000000n);
  assert.equal(parseDate("next Friday 12:00", zone, now), 1705060800000000000n);
  assert.equal(parseDate('TZ="America/New_York" 12:00', zone, now), 1704387600000000000n);
});

for (const input of [
  'TZ="America/New_York" 2024-03-10 02:30',
  'TZ=America/New_York 2024-01-05 12:00',
  'TZ="America/New_York 2024-01-05 12:00',
  'TZ="UTC" TZ="UTC" 2024-01-05',
  'TZ="/etc/localtime" 2024-01-05',
]) {
  test(`rejects invalid or nonvirtual embedded timezone: ${input}`, () => {
    assert.throws(() => parseDate(input, new TimeZone("UTC"), () => 0n));
  });
}
