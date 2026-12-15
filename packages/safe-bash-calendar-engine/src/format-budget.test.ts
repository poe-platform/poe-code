import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC");
const limits = settings({ limits: { maxOutputBytes: 64 } }).limits;

for (const directive of ["Y", "F", "z", "N"]) {
  test(`%${directive} checks output budget before allocating padding`, () => {
    assert.throws(() => formatDate(`%1000000000${directive}`, 0n, zone, limits), { code: "EFBIG" });
  });
}

for (const [format, expected] of [
  ["%63Y", "1970".padStart(63, "0") + "\n"],
  ["%63F", "1970".padStart(57, "0") + "-01-01\n"],
  ["%-1000000000Y", "1970\n"],
  ["%-1000000000F", "1970-01-01\n"],
] as const) {
  test(`${format} preserves valid formatting`, () => {
    assert.equal(formatDate(format, 0n, zone, limits), expected);
  });
}

for (const format of ["%64Y", "%64F", "é%62Y", "é%62F"]) {
  test(`${format} accounts for preceding UTF-8 bytes and newline`, () => {
    assert.throws(() => formatDate(format, 0n, zone, limits), { code: "EFBIG" });
  });
}
