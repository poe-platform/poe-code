import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

const zone = new TimeZone("UTC0");
const now = () => 0n;

// Recorded GNU coreutils 9.4 results: each suffix leaves 2024-01-05 unchanged.
for (const date of ["2024-01-05", "Jan 5 2024"]) {
  for (const modifier of ["", "this ", "next ", "last "]) {
    // A bare weekday after a month-name date makes GNU interpret 2024 as an
    // ordinal and use the current year; that separate ambiguity is not covered.
    if (date === "Jan 5 2024" && modifier === "") continue;
    for (const weekday of ["Fri", "Friday", "Mon", "Monday"]) {
      const input = `${date} ${modifier}${weekday}`;
      test(`explicit date takes precedence over trailing weekday: ${input}`, () => {
        assert.equal(parseDate(input, zone, now), 1704412800000000000n);
      });
    }
  }
}

test("trailing weekdays preserve source time, fractions, and relative adjustments", () => {
  assert.equal(parseDate("2024-01-05 00:15:00.123456789 +0530 next Monday", zone, now),
    1704393900123456789n);
  assert.equal(parseDate("2024-01-05 Monday 1 day", zone, now), 1704499200000000000n);
});

test("trailing weekdays retain invalid-date and duplicate-item checks", () => {
  for (const input of [
    "2024-02-30 Friday", "2024-13-05 Monday", "2024-01-05 25:00 Monday",
    "2024-01-05 Fry", "2024-01-05 Fri Mon", "Fri 2024-01-05 Mon",
    "2024-01-05 Monday junk", "2024-01-05 Monday 2024-01-06",
  ]) {
    assert.throws(() => parseDate(input, zone, now), input);
  }
});
