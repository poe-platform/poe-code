import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { DateFormatMemory, formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const limits = settings({ limits: { maxOutputBytes: 4096, maxFormatWidth: 1024 } }).limits;

for (const [format, expected, bigintStrings, numberStrings] of [
  ["%s", "1709251200\n", 1, 0],
  ["%Y-%m-%dT%H:%M:%S%z", "2024-03-01T00:00:00+0000\n", 0, 2],
  ["%%G %%N %%T %:G %", "%G %N %T %:G %\n", 0, 0],
] as const) {
  test(`${format} avoids unused calendar calculations and nanosecond strings`, t => {
    const zone = new TimeZone("UTC");
    const calendar = t.mock.method(Date.prototype, "setUTCFullYear");
    zone.fields(1709251200000000000n);
    const validationCalls = calendar.mock.callCount();
    calendar.mock.resetCalls();
    const fields = t.mock.method(zone, "fields");
    const nanoseconds = t.mock.method(BigInt.prototype, "toString");
    const numbers = t.mock.method(Number.prototype, "toString");
    assert.equal(formatDate(format, 1709251200000000000n, zone, limits), expected);
    assert.equal(fields.mock.callCount(), 1, "timezone validation still runs");
    assert.equal(calendar.mock.callCount(), validationCalls, "only timezone validation constructs calendar dates");
    assert.equal(nanoseconds.mock.callCount(), bigintStrings, "only requested bigint strings");
    assert.equal(numbers.mock.callCount(), numberStrings, "no unused clock strings");
  });
}

for (const [format, expected] of [
  ["%a %A %j %u %w %U %W %G %g %V", "Sun Sunday 003 7 0 01 00 2020 20 53"],
  ["%N %-N %3N %I %l %p %P %r %T %X", "123456789 123 123 12 12 AM am 12:00:00 AM 00:00:00 00:00:00"],
] as const) {
  test(`${format} reuses derived values for repeated directives`, t => {
    const zone = new TimeZone("UTC");
    const calendar = t.mock.method(Date.prototype, "setUTCFullYear");
    const nanoseconds = t.mock.method(BigInt.prototype, "toString");
    const instant = 1609632000123456789n;
    assert.equal(formatDate(format, instant, zone, limits), expected + "\n");
    const calendarCalls = calendar.mock.callCount();
    const nanosecondCalls = nanoseconds.mock.callCount();
    calendar.mock.resetCalls();
    nanoseconds.mock.resetCalls();
    assert.equal(formatDate(`${format}|${format}`, instant, zone, limits), `${expected}|${expected}\n`);
    assert.equal(calendar.mock.callCount(), calendarCalls);
    assert.equal(nanoseconds.mock.callCount(), nanosecondCalls);
  });
}

for (const format of ["%s", "%Y-%m-%dT%H:%M:%S%z", "%%G %%N %%T"]) {
  test(`${format} still rejects out-of-range timestamps`, () => {
    for (const instant of [-8640000000000000000001n, 8640000000000000000001n]) {
      assert.throws(() => formatDate(format, instant, new TimeZone("UTC"), limits),
        { message: "date is outside the supported range" });
    }
  });
}

// Recorded before deferring derived fields: admission order and cancellation
// checkpoints are part of the formatter's existing resource contract.
for (const [format, expected, reservations, peak, checkpoints] of [
  ["%s", "-1\n", [262, 784, 12, 10, 6], 1058, 2],
  ["%G %V %N", "1970 01 999999999\n", [262, 784, 16, 10, 784, 12, 12, 10, 784, 18, 26, 10, 36], 1138, 4],
] as const) {
  test(`${format} retains memory admissions and cancellation checkpoints`, () => {
    for (let cancelAt = 0; cancelAt <= checkpoints; cancelAt++) {
      let live = 0, maximum = 0, checks = 0;
      const admitted: number[] = [];
      const cancelled = new Error("cancelled");
      {
        using memory = new DateFormatMemory({ reserve(bytes) {
          admitted.push(bytes);
          live += bytes;
          maximum = Math.max(maximum, live);
          return () => { live -= bytes; };
        } });
        const check = () => { if (++checks === cancelAt) throw cancelled; };
        if (cancelAt) {
          assert.throws(() => formatDate(format, -1n, new TimeZone("UTC"), limits, "C", undefined, check, memory),
            error => error === cancelled);
          assert.equal(checks, cancelAt);
          assert.equal(live, 0);
        } else {
          assert.equal(formatDate(format, -1n, new TimeZone("UTC"), limits, "C", undefined, check, memory), expected);
          assert.deepEqual(admitted, reservations);
          assert.equal(maximum, peak);
          assert.equal(checks, checkpoints);
          assert.equal(live, expected.length * 2);
        }
      }
      assert.equal(live, 0);
    }
  });
}
