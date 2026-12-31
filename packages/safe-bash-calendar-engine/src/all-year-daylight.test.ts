import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";

for (const [name, offset] of [
  ["AAA0BBB,J1/0,J365/25", 3600],
  ["AAA0BBB,J1/0,J365/26", 3600],
  ["AAA0BBB-0:30,J1/0,J365/24:30", 1800],
  ["EST5EDT,0/0,J365/25", -14400],
] as const) {
  test(`${name} keeps daylight time across adjacent years`, () => {
    const zone = new TimeZone(name);
    for (const year of [2000, 2023, 2024, 2025]) {
      const boundary = Date.UTC(year, 0, 1, name.startsWith("EST") ? 5 : 0);
      for (const milliseconds of [boundary - 1000, boundary, boundary + 1000,
        boundary + 3599000, boundary + 3600000, boundary + 3601000,
        Date.UTC(year, 0, 15, 12), Date.UTC(year, 5, 15, 12), Date.UTC(year, 11, 15, 12)]) {
        const instant = BigInt(milliseconds) * 1000000n;
        const fields = zone.fields(instant);
        assert.equal(fields.offset, offset, `${name} at ${new Date(milliseconds).toISOString()}`);
        assert.equal(fields.zone, name.startsWith("EST") ? "EDT" : "BBB");
        assert.equal(zone.instant(fields), instant);
      }
    }
  });
}

test("weekday rules with extended transition times retain overlapping daylight intervals", () => {
  const zone = new TimeZone("AAA0BBB,M1.1.0/-167,M12.5.0/167");
  for (const year of [2000, 2023, 2024, 2025]) {
    for (const month of [0, 5, 11]) {
      const fields = zone.fields(BigInt(Date.UTC(year, month, 15, 12)) * 1000000n);
      assert.equal(fields.offset, 3600);
      assert.equal(fields.zone, "BBB");
      assert.equal(fields.hour, 13);
    }
  }
});

test("nonoverlapping annual intervals preserve the short standard-time gap and first fold occurrence", () => {
  const zone = new TimeZone("AAA0BBB,J1/0,J365/24");
  for (const year of [2000, 2023, 2024, 2025]) {
    const boundary = Date.UTC(year, 0, 1);
    for (const [delta, offset, label] of [
      [-3601000, 3600, "BBB"], [-3600000, -0, "AAA"], [-1000, -0, "AAA"],
      [0, 3600, "BBB"], [1000, 3600, "BBB"],
    ] as const) {
      const fields = zone.fields(BigInt(boundary + delta) * 1000000n);
      assert.equal(fields.offset, offset);
      assert.equal(fields.zone, label);
    }
    const fold = { year: year - 1, month: 12, day: 31, hour: 23, minute: 30, second: 0 };
    assert.equal(zone.instant(fold), BigInt(boundary - 5400000) * 1000000n);
  }
});
