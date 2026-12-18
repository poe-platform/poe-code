import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

const zone = new TimeZone("UTC");

// GNU Coreutils calendar date items document 14nov2022 alongside 14 Nov 2022.
for (const input of ["14nov2022", "14NoV2022", "14November2022", "14 Nov 2022", "14-Nov-2022",
  "14nov 2022", "14 nov2022"]) {
  test(`adjacent calendar fields: ${input}`, () => {
    assert.equal(parseDate(input, zone, () => 0n), 1668384000000000000n);
  });
}

for (const [input, expected] of [
  ["29feb2024", "2024-02-29"],
  ["14nov2022 tomorrow", "2022-11-15"],
  ["14nov2022 03:04:05 +0200", "2022-11-14T01:04:05Z"],
] as const) {
  test(`adjacent calendar fields preserve suffixes and leap days: ${input}`, () => {
    assert.equal(parseDate(input, zone, () => 0n), BigInt(Date.parse(expected)) * 1000000n);
  });
}

for (const input of ["0nov2022", "31nov2022", "29feb2023", "114nov2022", "14nove2022",
  "14nov2022junk", "14nov2022 junk", "14nov2022 24:00", "14nov999999999"]) {
  test(`rejects invalid adjacent calendar fields: ${input}`, () => {
    assert.throws(() => parseDate(input, zone, () => 0n));
  });
}
