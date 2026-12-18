import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

const zone = new TimeZone("UTC");

// GNU Coreutils calendar date items allow a dot after three-letter month names.
for (const [input, expected] of [
  ["Sep. 5 2024", "2024-09-05"],
  ["5 Sep. 2024", "2024-09-05"],
  ["Jan. 5 2024", "2024-01-05"],
  ["5 Dec. 2024", "2024-12-05"],
  ["5-sEp.-2024", "2024-09-05"],
  ["Sep. 5 2024 tomorrow", "2024-09-06"],
  ["Thu Sep. 5 00:00:00 2024", "2024-09-05"],
] as const) {
  test(`dotted month: ${input}`, () => {
    assert.equal(parseDate(input, zone, () => 0n), BigInt(Date.parse(`${expected}T00:00:00Z`)) * 1000000n);
  });
}

for (const input of ["Sep.. 5 2024", "5 S.ep 2024", ".Sep 5 2024", "Se. 5 2024", "Janu. 5 2024", "5 Xxx. 2024"]) {
  test(`rejects malformed dotted month: ${input}`, () => {
    assert.throws(() => parseDate(input, zone, () => 0n));
  });
}
