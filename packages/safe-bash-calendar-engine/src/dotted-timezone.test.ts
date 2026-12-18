import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

for (const [suffix, plain, expected] of [
  ["U.T.C.", "UTC", "2024-01-05T00:00:00Z"],
  ["E.S.T.", "EST", "2024-01-05T05:00:00Z"],
  ["e.s.t", "EST", "2024-01-05T05:00:00Z"],
  ["U.T.C.+2", "UTC+2", "2024-01-04T22:00:00Z"],
  ["G.M.T.-5:30", "GMT-5:30", "2024-01-05T05:30:00Z"],
] as const) {
  test(`dotted date timezone ${suffix} matches ${plain}`, () => {
    const zone = new TimeZone("America/New_York");
    const instant = parseDate(`2024-01-05 00:00 ${suffix}`, zone, () => 0n);
    assert.equal(instant, BigInt(Date.parse(expected)) * 1000000n);
    assert.equal(instant, parseDate(`2024-01-05 00:00 ${plain}`, zone, () => 0n));
  });
}

test("dotted timezone normalization preserves fractions and relative suffixes", () => {
  assert.equal(parseDate("2024-01-05 00:00:00.123456789 E.S.T. 1 day", new TimeZone("UTC"), () => 0n),
    1704517200123456789n);
});

test("unknown dotted timezone retains its diagnostic", () => {
  assert.throws(() => parseDate("2024-01-05 00:00 U.N.K.N.O.W.N.", new TimeZone("UTC"), () => 0n),
    { message: "unsupported date timezone: U.N.K.N.O.W.N." });
});

for (const suffix of ["U.T.C.+24", "U.T.C.+2:60", "E.S.T.+2", "+0.2", "U.T.C.+2.0", "."]) {
  test(`rejects invalid dotted timezone ${suffix}`, () => {
    assert.throws(() => parseDate(`2024-01-05 00:00 ${suffix}`, new TimeZone("UTC"), () => 0n));
  });
}
