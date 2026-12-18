import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

// GNU date's documented zone-item grammar: a standard zone plus DST adds one hour.
for (const month of ["01", "07"]) {
  test(`EST DST keeps a fixed daylight offset in month ${month}`, () => {
    const zone = new TimeZone("America/Los_Angeles");
    const date = `2024-${month}-05 00:00`;
    const daylight = parseDate(`${date} EST DST`, zone, () => 0n);
    assert.equal(daylight, BigInt(Date.parse(`2024-${month}-05T04:00:00Z`)) * 1000000n);
    assert.equal(daylight, parseDate(`${date} EDT`, zone, () => 0n));
    assert.equal(parseDate(`${date} EST`, zone, () => 0n), daylight + 3600000000000n);
  });
}

for (const [suffix, expected] of [
  ["PST DST", "2024-01-05T07:00:00Z"],
  ["NST DST", "2024-01-05T02:30:00Z"],
  ["CET DST", "2024-01-04T22:00:00Z"],
  ["UTC DST", "2024-01-04T23:00:00Z"],
  ["est\t dst", "2024-01-05T04:00:00Z"],
] as const) {
  test(`standard zone suffix: ${suffix}`, () => {
    assert.equal(parseDate(`2024-01-05 00:00 ${suffix}`, new TimeZone("UTC"), () => 0n),
      BigInt(Date.parse(expected)) * 1000000n);
  });
}

for (const suffix of ["EST DST DST", "EST DST extra", "EST extra", "ESTDST", "EDT DST", "BST DST", "Z DST", "+0100 DST", "UTC+1 DST", "UNKNOWN DST", "DST"]) {
  test(`rejects invalid daylight zone: ${suffix}`, () => {
    assert.throws(() => parseDate(`2024-01-05 00:00 ${suffix}`, new TimeZone("UTC"), () => 0n));
  });
}
