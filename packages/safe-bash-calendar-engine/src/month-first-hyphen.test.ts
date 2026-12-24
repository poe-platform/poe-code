import assert from "node:assert/strict";
import { test } from "node:test";
import { monthNames, parseDate, TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC0");
const limits = settings({}).limits;

// GNU coreutils 9.7 date/moname-d-y: recorded output, no reference process.
test("month-first hyphenated date matches GNU date", () => {
  const instant = parseDate("May-23-2003", zone, () => 0n);
  assert.equal(formatDate("%F", instant, zone, limits), "2003-05-23\n");
});

test("hyphenated dates accept full and abbreviated month names", () => {
  for (const [index, month] of monthNames.entries()) {
    for (const name of [month, month.slice(0, 3).toLowerCase()]) {
      const instant = parseDate(`${name}-23-2003`, zone, () => 0n);
      assert.equal(formatDate("%F", instant, zone, limits), `2003-${String(index + 1).padStart(2, "0")}-23\n`);
    }
  }
});

test("existing month-name date forms retain their meaning", () => {
  for (const input of ["May 23 2003", "May 23, 2003", "23-May-2003", "23 May 2003"]) {
    assert.equal(formatDate("%F", parseDate(input, zone, () => 0n), zone, limits), "2003-05-23\n", input);
  }
});

test("hyphenated month-first dates keep time and relative parsing", () => {
  for (const [input, expected] of [
    ["May-23-2003 12:34:56 +0200", "2003-05-23T10:34:56"],
    ["May-23-2003 1 day", "2003-05-24T00:00:00"],
    ["Feb-29-2004", "2004-02-29T00:00:00"]
  ] as const) {
    assert.equal(formatDate("%FT%T", parseDate(input, zone, () => 0n), zone, limits), `${expected}\n`, input);
  }
});

test("invalid hyphenated month-first dates remain rejected", () => {
  for (const input of ["May-00-2003", "May-32-2003", "Feb-29-2003", "Apr-31-2003", "Unknown-23-2003", "May--23-2003", "May-23,-2003", "May-23 2003", "May 23-2003", "May-23", "Sept.-23-2003", "May-23-2003junk", "May-23-2003 May-24-2003"]) {
    assert.throws(() => parseDate(input, zone, () => 0n), input);
  }
});

test("hyphenated date parsing observes the execution budget", () => {
  const cancelled = new Error("cancelled");
  assert.throws(() => parseDate("May-23-2003", zone, () => 0n, () => { throw cancelled; }), error => error === cancelled);
});
