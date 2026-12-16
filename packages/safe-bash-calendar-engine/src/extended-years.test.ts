import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

// Recorded GNU date UTC output; no host date process is needed by the suite.
for (const [input, expected] of [
  ["9999-12-31", "9999-12-31 253402214400 9999-52-5 365"],
  ["10000-01-01", "+10000-01-01 253402300800 9999-52-6 001"],
  ["10000-02-29", "+10000-02-29 253407398400 10000-09-2 060"],
  ["100000-01-01", "+100000-01-01 3093527980800 99999-52-6 001"],
  ["@253402300800", "+10000-01-01 253402300800 9999-52-6 001"],
  ["@-377736739200", "-10000-01-01 -377736739200 -10001-52-6 001"],
  ["Jan 1 10000", "+10000-01-01 253402300800 9999-52-6 001"],
  ["1-Jan-10000", "+10000-01-01 253402300800 9999-52-6 001"],
  ["Sat Jan 1 00:00:00 UTC 10000", "+10000-01-01 253402300800 9999-52-6 001"],
  ["1/1/10000", "+10000-01-01 253402300800 9999-52-6 001"],
  ["10000/1/1", "+10000-01-01 253402300800 9999-52-6 001"],
  ["9999-12-31 tomorrow", "+10000-01-01 253402300800 9999-52-6 001"],
  ["275760-09-13", "+275760-09-13 8640000000000 275760-37-6 257"],
  ["@-8640000000000", "-271821-04-20 -8640000000000 -271821-16-2 110"],
] as const) {
  test(`extended calendar year: ${input}`, () => {
    const zone = new TimeZone("UTC");
    assert.equal(formatDate("%F %s %G-%V-%u %j", parseDate(input, zone, () => 0n), zone, settings({}).limits), expected + "\n");
  });
}

for (const zoneName of ["UTC", "EST5", "America/New_York", "EST5EDT,M3.2.0/2,M11.1.0/2"]) {
  test(`extended year preserves local time in ${zoneName}`, () => {
    const zone = new TimeZone(zoneName);
    const instant = parseDate("10000-07-01 12:34:56", zone, () => 0n);
    assert.equal(formatDate("%Y-%m-%d %T", instant, zone, settings({}).limits), "10000-07-01 12:34:56\n");
  });
}

test("extended ISO years retain explicit padding and output limits", () => {
  const zone = new TimeZone("UTC"), instant = 253402300800000000000n;
  assert.equal(formatDate("%Y|%F|%-F|%_F|%015F", instant, zone, settings({}).limits),
    "10000|+10000-01-01|10000-01-01|10000-01-01|000010000-01-01\n");
  assert.throws(() => formatDate("%F", instant, zone, settings({ limits: { maxOutputBytes: 12 } }).limits), { code: "EFBIG" });
});

for (const input of ["10001-02-29", "10000-13-01", "275760-09-14", "@8640000000000.000000001", "@-8640000000000.000000001"]) {
  test(`extended years retain calendar and instant bounds: ${input}`, () => {
    assert.throws(() => parseDate(input, new TimeZone("UTC"), () => 0n));
  });
}
