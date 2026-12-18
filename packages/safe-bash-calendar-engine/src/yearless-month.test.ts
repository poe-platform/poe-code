import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDate, TimeZone } from "./time-env/calendar.js";

const now = () => BigInt(Date.parse("2024-07-01T12:00:00Z")) * 1000000n;

for (const [input, expected] of [
  ["1/5", "2024-01-05T00:00:00Z"],
  ["1/5 10:30 +0200", "2024-01-05T08:30:00Z"],
  ["2/29", "2024-02-29T00:00:00Z"],
  ["1/5 tomorrow 10:00", "2024-01-06T10:00:00Z"],
  ["Jan 5", "2024-01-05T00:00:00Z"],
  ["5 Jan", "2024-01-05T00:00:00Z"],
  ["Dec 25 10:30", "2024-12-25T10:30:00Z"],
  ["25 December 10:30", "2024-12-25T10:30:00Z"],
  ["February 29", "2024-02-29T00:00:00Z"],
  ["Jan 5 10:30 +0200", "2024-01-05T08:30:00Z"],
] as const) {
  test(`date defaults to the current year: ${input}`, () => {
    assert.equal(parseDate(input, new TimeZone("UTC"), now), BigInt(Date.parse(expected)) * 1000000n);
  });
}

test("yearless dates use the virtual timezone's current year", () => {
  const newYear = () => BigInt(Date.parse("2025-01-01T00:30:00Z")) * 1000000n;
  assert.equal(parseDate("1/5", new TimeZone("America/New_York"), newYear),
    BigInt(Date.parse("2024-01-05T05:00:00Z")) * 1000000n);
  assert.equal(parseDate("Jan 5", new TimeZone("America/New_York"), newYear),
    BigInt(Date.parse("2024-01-05T05:00:00Z")) * 1000000n);
  assert.equal(parseDate("Jan 5", new TimeZone("UTC"), newYear),
    BigInt(Date.parse("2025-01-05T00:00:00Z")) * 1000000n);
  assert.throws(() => parseDate("2/29", new TimeZone("UTC"), newYear));
  assert.throws(() => parseDate("Feb 29", new TimeZone("UTC"), newYear));
});

for (const input of ["2/30", "13/5", "1/0", "1/5/", "1/5/202", "1/5 24:00", "1/5 junk", "Feb 30", "Jan 0", "Jan 32", "Janu 5", "Jan 5 24:00", "Jan 5 junk"]) {
  test(`rejects invalid yearless date: ${input}`, () => {
    assert.throws(() => parseDate(input, new TimeZone("UTC"), now));
  });
}

test("yearless numeric dates keep the current year literal", () => {
  const ancient = () => BigInt(Date.parse("0068-07-01T12:00:00Z")) * 1000000n;
  assert.equal(parseDate("1/5", new TimeZone("UTC"), ancient),
    BigInt(Date.parse("0068-01-05T00:00:00Z")) * 1000000n);
});

for (const year of [0, 1, 24, 68, 69, 99, 100, 999, 1000]) {
  for (const input of ["Jan 5", "5 Jan"]) {
    test(`yearless month date keeps virtual year ${year}: ${input}`, () => {
      const zone = new TimeZone("UTC");
      const yearText = String(year).padStart(4, "0");
      const ancient = () => parseDate(`${yearText}-01-01`, zone, () => 0n);
      assert.equal(parseDate(input, zone, ancient), parseDate(`${yearText}-01-05`, zone, () => 0n));
    });
  }
}
