import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone, utcMilliseconds } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC");
const limits = settings({}).limits;

// GNU coreutils' documented + flag includes the sign in the field width.
for (const [format, expected] of [
  ["%+5Y", "+1970"], ["%+3C", "+19"], ["%+12F", "+01970-01-01"],
  ["%+5G", "+1970"], ["%+4Y", "1970"], ["%+2C", "19"],
  ["%+10F", "1970-01-01"], ["%+11F", "+1970-01-01"],
  ["%+Y", "1970"], ["%+C", "19"], ["%+F", "1970-01-01"],
  ["%5Y", "01970"], ["%C", "19"], ["%F", "1970-01-01"], ["%+", "%+"],
  ["%+05Y", "01970"], ["%0+5Y", "+1970"], ["%+-5Y", "1970"],
  ["%+_5Y", " 1970"], ["%+3d", "001"],
] as const) {
  test(`${format} formats year padding and preserves existing directives`, () => {
    assert.equal(formatDate(format, 0n, zone, limits), expected + "\n");
  });
}

for (const [year, format, expected] of [
  [12019, "%+Y|%+C|%+13F", "+12019|+120|+012019-01-01"],
  [-1, "%+5Y|%+3C|%+12F", "-0001|-01|-00001-01-01"],
] as const) {
  test(`plus padding preserves the sign of year ${year}`, () => {
    const instant = BigInt(utcMilliseconds({ year, month: 1, day: 1, hour: 0, minute: 0, second: 0 })) * 1_000_000n;
    assert.equal(formatDate(format, instant, zone, limits), expected + "\n");
  });
}

for (const [format, expected] of [
  ["%+5Y", "+1970"], ["%+3C", "+19"], ["%+12F", "+01970-01-01"],
] as const) {
  test(`${format} budgets the sign, preceding UTF-8 bytes and newline`, () => {
    const maxOutputBytes = expected.length + 3;
    assert.equal(formatDate("é" + format, 0n, zone, settings({ limits: { maxOutputBytes } }).limits), "é" + expected + "\n");
    assert.throws(() => formatDate("é" + format, 0n, zone,
      settings({ limits: { maxOutputBytes: maxOutputBytes - 1 } }).limits), { code: "EFBIG" });
    assert.throws(() => formatDate(format, 0n, zone,
      settings({ limits: { maxFormatWidth: expected.length - 1 } }).limits), { code: "EFBIG" });
  });
}

for (const code of ["Y", "C", "G", "F"]) {
  test(`%+${code} rejects excessive padding before allocating it`, () => {
    for (const limited of [{ maxFormatWidth: 64 }, { maxOutputBytes: 64 }]) {
      assert.throws(() => formatDate(`%+1000000000${code}`, 0n, zone,
        settings({ limits: limited }).limits), { code: "EFBIG" });
    }
  });
}
