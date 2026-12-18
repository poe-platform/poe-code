import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC");
const limits = settings({}).limits;

// GNU date's %C truncates the year toward zero, preserving the negative sign.
for (const [year, expected] of [
  [-9999, "-9999|-99|-99|-099| -99"],
  [-101, "-101|-1|-1|-001|  -1"],
  [-100, "-100|-1|-1|-001|  -1"],
  [-99, "-099|-0|-0|-000|  -0"],
  [-1, "-001|-0|-0|-000|  -0"],
  [0, "0000|00|0|0000|   0"],
  [1, "0001|00|0|0000|   0"],
  [99, "0099|00|0|0000|   0"],
  [100, "0100|01|1|0001|   1"],
  [9999, "9999|99|99|0099|  99"],
] as const) {
  test(`%C preserves signed century and padding for year ${year}`, () => {
    const date = new Date(0);
    date.setUTCFullYear(year, 0, 1);
    assert.equal(formatDate("%Y|%C|%-C|%04C|%_4C", BigInt(date.getTime()) * 1_000_000n, zone, limits), expected + "\n");
  });
}

test("%C retains format width and UTF-8 output budgets for negative zero", () => {
  const date = new Date(0);
  date.setUTCFullYear(-1, 0, 1);
  const instant = BigInt(date.getTime()) * 1_000_000n;
  assert.equal(formatDate("é%04C", instant, zone, settings({ limits: { maxOutputBytes: 7 } }).limits), "é-000\n");
  for (const limited of [{ maxFormatWidth: 3 }, { maxOutputBytes: 6 }]) {
    assert.throws(() => formatDate("é%04C", instant, zone, settings({ limits: limited }).limits), { code: "EFBIG" });
  }
  assert.throws(() => formatDate("%1000000000C", instant, zone,
    settings({ limits: { maxOutputBytes: 64 } }).limits), { code: "EFBIG" });
});
