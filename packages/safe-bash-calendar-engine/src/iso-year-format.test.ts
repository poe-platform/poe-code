import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC0");
const limits = settings({}).limits;

// Recorded GNU date output in LC_ALL=C TZ=UTC0; no native date runs in tests.
for (const [seconds, expected] of [
  [-118938240000n, "-1800-12-31|-1799|01|01|-18"],
  [-115782566400n, "-1700-12-31|-1699|01|01|-17"],
  [-106315459200n, "-1400-12-31|-1399|01|01|-14"],
  [-103159785600n, "-1300-12-31|-1299|01|01|-13"],
  [-93692678400n, "-1000-12-31|-999|01|01|-10"],
  [-90537004800n, "-900-12-31|-899|01|01|-9"],
  [-81069897600n, "-600-12-31|-599|01|01|-6"],
  [-77914224000n, "-500-12-31|-499|01|01|-5"],
  [-68447376000n, "-200-12-28|-200|00|52|-2"],
  [-68447289600n, "-200-12-29|-199|01|01|-2"],
  [-68447203200n, "-200-12-30|-199|01|01|-2"],
  [-68447116800n, "-200-12-31|-199|01|01|-2"],
  [-65291529600n, "-100-12-30|-100|00|52|-1"],
  [-65291443200n, "-100-12-31|-099|01|01|-1"],
  [-65291356800n, "-099-01-01|-099|99|01|-0"],
  [-65259907200n, "-099-12-31|-098|98|01|-0"],
  [-62198755200n, "-001-01-01|-002|02|53|-0"],
  [-62167219200n, "0000-01-01|-001|01|52|00"],
  [-62135596800n, "0001-01-01|0001|01|01|00"],
  [-59011459200n, "0100-01-01|0099|99|53|01"],
  [-2209075200n, "1899-12-31|1899|99|52|18"],
  [-2177539200n, "1900-12-31|1901|01|01|19"],
  [946684800n, "2000-01-01|1999|99|52|20"],
  [1609459200n, "2021-01-01|2020|20|53|20"],
] as const) {
  test(`ISO year formatting at @${seconds}`, () => {
    assert.equal(formatDate("%F|%G|%g|%V|%C", seconds * 1_000_000_000n, zone, limits), expected + "\n");
  });
}

test("%g preserves padding and limits at a negative century rollover", () => {
  const instant = -65291443200000000000n;
  assert.equal(formatDate("%g|%-g|%_g|%04g|%_4g", instant, zone, limits), "01|1| 1|0001|   1\n");
  assert.equal(formatDate("é%04g", instant, zone, settings({ limits: { maxOutputBytes: 7 } }).limits), "é0001\n");
  for (const limited of [{ maxFormatWidth: 3 }, { maxOutputBytes: 6 }]) {
    assert.throws(() => formatDate("é%04g", instant, zone, settings({ limits: limited }).limits), { code: "EFBIG" });
  }
  assert.throws(() => formatDate("%g", instant, zone, settings({ limits: { maxOutputBytes: 1 } }).limits), { code: "EFBIG" });
});
