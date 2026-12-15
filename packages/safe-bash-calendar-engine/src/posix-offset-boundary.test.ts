import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { CommandFailure, settings } from "./time-env/shared.js";

// Fixed and seasonal POSIX zones share the 24-hour offset limit.
for (const [name, expected, offset] of [
  ["XXX24", "1969-12-31 00:00:00 -2400 XXX", -86400],
  ["XXX+24", "1969-12-31 00:00:00 -2400 XXX", -86400],
  ["XXX-24", "1970-01-02 00:00:00 +2400 XXX", 86400],
  [":<+24>-24", "1970-01-02 00:00:00 +2400 +24", 86400],
  ["XXX23", "1969-12-31 01:00:00 -2300 XXX", -82800],
  ["XXX24:59:59", "1969-12-30 23:00:01 -2459 XXX", -89999],
  ["XXX24YYY,M3.2.0,M11.1.0", "1969-12-31 00:00:00 -2400 XXX", -86400],
] as const) {
  test(`POSIX offset boundary: ${name}`, () => {
    const zone = new TimeZone(name);
    assert.equal(zone.fields(0n).offset, offset);
    assert.equal(formatDate("%F %T %z %Z", 0n, zone, settings({}).limits), `${expected}\n`);
    assert.equal(zone.instant(zone.fields(0n)), 0n);
  });
}

for (const name of ["XXX25", "XXX-25", "XXX24:60", "XXX24:00:60"]) {
  test(`invalid POSIX offset: ${name}`, () => {
    assert.throws(() => new TimeZone(name), CommandFailure);
  });
}

test("numeric date offsets retain the 23-hour limit", () => {
  assert.equal(new TimeZone("+23", true).fields(0n).offset, 82800);
  for (const offset of ["+24", "-24"]) {
    assert.throws(() => new TimeZone(offset, true), CommandFailure);
  }
});
