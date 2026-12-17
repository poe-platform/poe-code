import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncTouch } from "./internal.js";
import { touchTimes } from "./commands/touch-times.js";

const base = { atimeNs: 1577934245123456789n, mtimeNs: 1577934245987654321n };

test("touch dates retain the calendar engine's nanosecond instants", () => {
  assert.deepEqual(touchTimes("2020-01-02 03:04:05.123456789", undefined, "UTC", base), {
    atimeNs: 1577934245123456789n, mtimeNs: 1577934245123456789n,
  });
  assert.deepEqual(touchTimes("1 second", undefined, "UTC", base), {
    atimeNs: base.atimeNs + 1000000000n, mtimeNs: base.mtimeNs + 1000000000n,
  });
  assert.deepEqual(touchTimes(undefined, undefined, "UTC", base), base);
});

test("touch timestamps retain the reference year, timezone and leap-second handling", () => {
  assert.deepEqual(touchTimes(undefined, "01020304.05", "UTC", base), {
    atimeNs: 1577934245000000000n, mtimeNs: 1577934245000000000n,
  });
  assert.deepEqual(touchTimes(undefined, "202001020304.60", "UTC", base), {
    atimeNs: 1577934300000000000n, mtimeNs: 1577934300000000000n,
  });
  assert.deepEqual(touchTimes(undefined, "202001020304.05", "Asia/Kolkata", base), {
    atimeNs: 1577914445000000000n, mtimeNs: 1577914445000000000n,
  });
  assert.throws(() => touchTimes(undefined, "202001020304.123", "UTC", base), {
    message: "invalid date format '202001020304.123'",
  });
});

test("the synchronous millisecond filesystem contract remains supported", () => {
  let timestamps: { atimeMs?: number; mtimeMs?: number } | undefined;
  const result = evalSyncTouch(["-d", "2020-01-02 03:04:05.125", "/file"],
    () => "file", () => new Uint8Array(), () => true,
    (_path, update) => {
      timestamps = update({ atimeMs: 0, mtimeMs: 0 });
      return true;
    });
  assert.equal(result, "");
  assert.deepEqual(timestamps, { atimeMs: 1577934245125, mtimeMs: 1577934245125 });
});
