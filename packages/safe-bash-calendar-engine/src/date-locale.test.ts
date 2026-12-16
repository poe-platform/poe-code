import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate } from "./time-env/format.js";
import { TimeZone, parseDate } from "./time-env/calendar.js";
import { settings } from "./time-env/shared.js";

// GNU libc 2.39 LC_TIME definitions, used by GNU date 9.4.
const zone = new TimeZone("UTC");
const instant = parseDate("2024-01-05 10:20:30", zone, () => 0n);
for (const [locale, format, expected] of [
  ["fr_FR.UTF-8", "%A %B|%c|%x|%X", "vendredi janvier|ven. 05 janv. 2024 10:20:30|05/01/2024|10:20:30"],
  ["ja_JP.UTF-8", "%EC|%Ey|%EY|%Ex|%Od %Om %OH", "令和|06|令和06年|令和06年01月05日|五 一 十"],
  ["C.UTF-8", "%a %b|%c|%x|%X|%EY|%Od", "Fri Jan|Fri Jan  5 10:20:30 2024|01/05/24|10:20:30|2024|05"],
  ["missing_LOCALE", "%A %B", "Friday January"],
] as const) {
  test(`date display uses ${locale}`, () => {
    assert.equal(formatDate(format, instant, zone, settings({}).limits, locale), expected + "\n");
  });
}

test("localized UTF-8 output obeys the byte budget", () => {
  assert.throws(() => formatDate("%A", instant, zone, settings({ limits: { maxOutputBytes: 9 } }).limits, "ja_JP"), { code: "EFBIG" });
});

for (const [input, locale, expected] of [
  ["2019-04-30", "ja_JP", "平成31年"],
  ["2019-05-01", "ja_JP", "令和元年"],
  ["2024-01-05", "th_TH", "พ.ศ. 2567"],
] as const) {
  test(`era boundary ${input} in ${locale}`, () => {
    assert.equal(formatDate("%EY", parseDate(input, zone, () => 0n), zone, settings({}).limits, locale), expected + "\n");
  });
}

test("locale formatting uses the selected timezone's calendar date", () => {
  const paris = new TimeZone("Europe/Paris");
  const beforeMidnight = parseDate("2024-01-05 23:30:00", zone, () => 0n);
  assert.equal(formatDate("%A %x %X", beforeMidnight, paris, settings({}).limits, "fr_FR"), "samedi 06/01/2024 00:30:00\n");
});

test("locale composites can use alternative century and meridian directives", () => {
  assert.equal(formatDate("%x", instant, zone, settings({}).limits, "lzh_TW"), "廿廿四年一月五日\n");
  assert.equal(formatDate("%Op", instant, zone, settings({}).limits, "ja_JP"), "午前\n");
});
