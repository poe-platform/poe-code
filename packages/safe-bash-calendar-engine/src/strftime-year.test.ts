import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC0");
const limits = settings({}).limits;

// Recorded GNU date 9.4 results: locale composites use libc's year rules.
for (const [seconds, c, us, direct] of [
  [-62198755200n, "Fri Jan  1 00:00:00 -1|01/01/99", "Fri 01 Jan -1 12:00:00 AM UTC|01/01/-1", "-001|-001-01-01|01/01/01"],
  [-62167219200n, "Sat Jan  1 00:00:00 0|01/01/00", "Sat 01 Jan 0 12:00:00 AM UTC|01/01/0", "0000|0000-01-01|01/01/00"],
  [-62135596800n, "Mon Jan  1 00:00:00 1|01/01/01", "Mon 01 Jan 1 12:00:00 AM UTC|01/01/1", "0001|0001-01-01|01/01/01"],
  [-30641760000n, "Tue Jan  1 00:00:00 999|01/01/99", "Tue 01 Jan 999 12:00:00 AM UTC|01/01/999", "0999|0999-01-01|01/01/99"],
  [253402300800n, "Sat Jan  1 00:00:00 10000|01/01/00", "Sat 01 Jan 10000 12:00:00 AM UTC|01/01/10000", "10000|+10000-01-01|01/01/00"],
] as const) {
  for (const [locale, composite] of [["C", c], ["en_US.utf8", us]] as const) {
    test(`locale composite years preserve direct date fields in ${locale} at @${seconds}`, () => {
      const format = "%c|%x|%Ec|%Ex|%Y|%F|%D";
      const expected = `${composite}|${composite}|${direct}\n`;
      const instant = seconds * 1_000_000_000n;
      assert.equal(formatDate(format, instant, zone, limits, locale), expected);
      assert.deepEqual(formatDate(new TextEncoder().encode(format), instant, zone, limits, locale),
        new TextEncoder().encode(expected));
    });
  }
}

test("locale composite width and case apply after rendering its year", () => {
  assert.equal(formatDate("%_40c|%-c|%^c", -62135596800000000000n, zone, limits, "en_US.utf8"),
    "            Mon 01 Jan 1 12:00:00 AM UTC|Mon 01 Jan 1 12:00:00 AM UTC|MON 01 JAN 1 12:00:00 AM UTC\n");
});

// Recorded Bash/glibc and GNU date results in LC_ALL=C.UTF-8 TZ=UTC0.
for (const [seconds, bash, date] of [
  [-62198755200n, "-1|99|-1|-2|98|-1-01-01", "-001|01|-0|-002|02|-001-01-01"],
  [-62167219200n, "0|00|0|-1|99|0-01-01", "0000|00|00|-001|01|0000-01-01"],
  [-62135596800n, "1|01|0|1|01|1-01-01", "0001|01|00|0001|01|0001-01-01"],
  [-30641760000n, "999|99|9|999|99|999-01-01", "0999|99|09|0999|99|0999-01-01"],
  [253402300800n, "10000|00|100|9999|99|10000-01-01", "10000|00|100|9999|99|+10000-01-01"],
  [0n, "1970|70|19|1970|70|1970-01-01", "1970|70|19|1970|70|1970-01-01"],
] as const) {
  test(`year rendering preserves both consumer contracts at @${seconds}`, () => {
    const instant = seconds * 1_000_000_000n;
    const format = "%Y|%y|%C|%G|%g|%F";
    assert.equal(formatDate(format, instant, zone, limits, "C.UTF-8"), date + "\n");
    assert.equal(formatDate(format, instant, zone, limits, "C.UTF-8", undefined, undefined, undefined, "strftime"), bash + "\n");
  });
}

test("strftime composite years retain output and width limits", () => {
  const instant = -62135596800000000000n;
  for (const [format, limited] of [
    ["%F", { maxOutputBytes: 7 }],
    ["%100F", { maxFormatWidth: 99 }],
    ["%100Y", { maxOutputBytes: 100 }],
  ] as const) {
    assert.throws(() => formatDate(format, instant, zone, settings({ limits: limited }).limits,
      "C.UTF-8", undefined, undefined, undefined, "strftime"), { code: "EFBIG" });
  }
});
