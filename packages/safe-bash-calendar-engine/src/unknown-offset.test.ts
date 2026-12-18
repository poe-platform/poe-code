import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

for (const [name, numeric, expected] of [
  ["<-00>0", false, "-0000|-00:00|-00:00:00|-00|"],
  ["<-00>-0", false, "-0000|-00:00|-00:00:00|-00|"],
  ["UTC0", false, "+0000|+00:00|+00:00:00|+00|UTC"],
  ["<+00>0", false, "+0000|+00:00|+00:00:00|+00|+00"],
  ["<-01>1", false, "-0100|-01:00|-01:00:00|-01|-01"],
  ["CET-1", false, "+0100|+01:00|+01:00:00|+01|CET"],
  ["+05:30:45", true, "+0530|+05:30|+05:30:45|+05:30:45|UTC"],
  ["-00:00", true, "+0000|+00:00|+00:00:00|+00|UTC"],
  ["Unknown/Timezone", false, "+0000|+00:00|+00:00:00|+00|UTC"],
] as const) {
  test(`${name} preserves timezone offset and label semantics`, () => {
    assert.equal(formatDate("%z|%:z|%::z|%:::z|%Z", 0n,
      new TimeZone(name, numeric), settings({}).limits), expected + "\n");
  });
}

test("unknown-zero offsets account for signs, padding, UTF-8, and newline", () => {
  const zone = new TimeZone("<-00>0");
  for (const [format, expected] of [
    ["%z", "-0000"], ["%:z", "-00:00"], ["%::z", "-00:00:00"], ["%:::z", "-00"],
    ["%8z", "-0000000"], ["%_8z", "      -0"], ["%-z", "-0"], ["%Z", ""],
  ]) {
    const output = `é${expected}\n`;
    const maxOutputBytes = Buffer.byteLength(output);
    assert.equal(formatDate(`é${format}`, 0n, zone,
      settings({ limits: { maxOutputBytes } }).limits), output);
    assert.throws(() => formatDate(`é${format}`, 0n, zone,
      settings({ limits: { maxOutputBytes: maxOutputBytes - 1 } }).limits), { code: "EFBIG" });
  }
});
