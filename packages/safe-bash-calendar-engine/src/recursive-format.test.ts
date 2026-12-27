import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { DateFormatMemory, formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const limits = settings({}).limits;

for (const [timestamp, expected] of [
  ["2024-03-10T06:59:59Z", "dim. 10 mars 2024 01:59:59|10/03/2024|01:59:59|-0500|EST\n"],
  ["2024-03-10T07:00:00Z", "dim. 10 mars 2024 03:00:00|10/03/2024|03:00:00|-0400|EDT\n"],
  ["2024-11-03T05:59:59Z", "dim. 03 nov. 2024 01:59:59|03/11/2024|01:59:59|-0400|EDT\n"],
  ["2024-11-03T06:00:00Z", "dim. 03 nov. 2024 01:00:00|03/11/2024|01:00:00|-0500|EST\n"],
]) {
  test(`recursive locale formatting resolves timezone fields once at ${timestamp}`, t => {
    const zone = new TimeZone("America/New_York");
    const fields = t.mock.method(zone, "fields");
    const instant = BigInt(Date.parse(timestamp!)) * 1_000_000n;
    assert.equal(formatDate("%c|%x|%X|%z|%Z", instant, zone, limits, "fr_FR.UTF-8"), expected);
    assert.equal(fields.mock.callCount(), 1);
  });
}

test("recursive formats retain era and alternative digits across calls and byte formats", t => {
  const zone = new TimeZone("Asia/Tokyo");
  const fields = t.mock.method(zone, "fields");
  const format = "%EY|%Ex|%Od";
  for (const [timestamp, expected] of [
    ["2019-04-30T14:59:59Z", "平成31年|平成31年04月30日|三十\n"],
    ["2019-04-30T15:00:00Z", "令和元年|令和元年05月01日|一\n"],
  ]) {
    const instant = BigInt(Date.parse(timestamp!)) * 1_000_000n;
    for (const bytes of [false, true]) {
      fields.mock.resetCalls();
      const result = formatDate(bytes ? new TextEncoder().encode(format) : format, instant, zone, limits, "ja_JP");
      assert.deepEqual(result, bytes ? new TextEncoder().encode(expected) : expected);
      assert.equal(fields.mock.callCount(), 1);
    }
  }
});

test("composite case and padding modifiers preserve UTF-8 output limits", () => {
  const zone = new TimeZone("America/New_York");
  const instant = 1700000000_000000000n;
  const expected = "    MAR. 14 NOV. 2023 17:13:20\n";
  const bytes = new TextEncoder().encode(expected).length;
  assert.equal(formatDate("%^30c", instant, zone, settings({ limits: { maxOutputBytes: bytes } }).limits, "fr_FR"), expected);
  assert.throws(() => formatDate("%^30c", instant, zone, settings({ limits: { maxOutputBytes: bytes - 1 } }).limits, "fr_FR"), { code: "EFBIG" });
  assert.throws(() => formatDate("%1000000000c", instant, zone, settings({ limits: { maxFormatWidth: 64 } }).limits, "fr_FR"), { code: "EFBIG" });
});

// Recorded before context reuse: recursive admission and cancellation order.
test("recursive formatting preserves memory admissions and cancellation checkpoints", () => {
  const reservations = [286, 784, 286, 784, 16, 10, 784, 12, 12, 10, 784, 18, 10, 784, 16, 10, 784, 24, 10, 56, 672, 62, 10, 56];
  const expected = "jeu. 01 janv. 1970 00:00:00\n";
  for (const [denyAt, cancelAt] of [
    [0, 0],
    ...reservations.map((_, index) => [index + 1, 0]),
    ...Array.from({ length: 8 }, (_, index) => [0, index + 1]),
  ]) {
    let live = 0, peak = 0, checks = 0;
    const admitted: number[] = [];
    const reason = new Error("budget exhausted");
    {
      using memory = new DateFormatMemory({ reserve(bytes) {
        admitted.push(bytes);
        if (admitted.length === denyAt) throw reason;
        live += bytes;
        peak = Math.max(peak, live);
        return () => { live -= bytes; };
      } });
      const run = () => formatDate("%c", 0n, new TimeZone("UTC"), limits, "fr_FR", undefined,
        () => { if (++checks === cancelAt) throw reason; }, memory);
      if (denyAt || cancelAt) {
        assert.throws(run, error => error === reason);
        assert.equal(live, 0);
      } else {
        assert.equal(run(), expected);
        assert.deepEqual(admitted, reservations);
        assert.equal(peak, 2266);
        assert.equal(checks, 8);
        assert.equal(live, expected.length * 2);
      }
    }
    assert.equal(live, 0);
  }
});
