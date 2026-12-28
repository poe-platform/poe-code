import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { DateFormatMemory, formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC");
const limits = settings({}).limits;

// Recorded with GNU coreutils date 9.4, LC_ALL=C TZ=UTC date -u -d @0 +FORMAT.
for (const [format, expected] of [
  ["%Q|%K|%J|%v", "%Q|%K|%J|%v"],
  ["%8Q", "     %8Q"], ["%_8K", "    %_8K"], ["%08J", "0000%08J"],
  ["%-8Q", "%-8Q"], ["%3Q", "%3Q"], ["%+8v", "0000%+8v"],
  ["%^v", "%^V"], ["%#v", "%#v"], ["%^8v", "    %^8V"],
  ["%#8v", "    %#8v"], ["%^#8v", "   %^#8V"],
  ["%8Y|%_8Y|%08Y|%-8Y|%^Y", "00001970|    1970|00001970|1970|1970"],
  ["%%|%8%|%08%|%-8%", "%|      %8%|00000%08%|%-8%"],
] as const) {
  test(`unknown date directives retain modifiers: ${format}`, () => {
    assert.equal(formatDate(format, 0n, zone, limits), expected + "\n");
    assert.deepEqual(formatDate(new TextEncoder().encode(format), 0n, zone, limits), new TextEncoder().encode(expected + "\n"));
  });
}

// Invalid UTF-8 remains byte data even when its directive has flags and a width.
for (const [input, expected] of [
  ["2538ff", "20202020202538ff0a"],
  ["255e38ff", "20202020255e38ff0a"],
  ["253038ff", "30303030253038ff0a"],
  ["ff255e3876fe", "ff20202020255e3856fe0a"],
]) {
  test(`unknown directive preserves bytes: ${input}`, () => {
    assert.deepEqual(formatDate(Buffer.from(input!, "hex"), 0n, zone, limits), new Uint8Array(Buffer.from(expected!, "hex")));
  });
}

test("unknown directive padding respects width and UTF-8 output limits", () => {
  for (const format of ["é%8Q", "é%08v", "é%^8v"]) {
    assert.equal(formatDate(format, 0n, zone, settings({ limits: { maxOutputBytes: 11 } }).limits).length, 10);
    for (const limited of [{ maxOutputBytes: 10 }, { maxFormatWidth: 7 }]) {
      assert.throws(() => formatDate(format, 0n, zone, settings({ limits: limited }).limits), { code: "EFBIG" });
    }
  }
  assert.throws(() => formatDate("%1000000000Q", 0n, zone, settings({ limits: { maxOutputBytes: 64 } }).limits), { code: "EFBIG" });
});

test("unknown directive padding releases memory on every denied reservation", () => {
  let totalCalls = 0;
  for (let denyAt = 0; denyAt <= totalCalls; denyAt++) {
    let live = 0, calls = 0;
    const reason = { denyAt };
    {
      using memory = new DateFormatMemory({ reserve(bytes) {
        if (++calls === denyAt) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } });
      const run = () => formatDate("é%64Q%^64v", 0n, zone, limits, "C", undefined, undefined, memory);
      if (denyAt) assert.throws(run, error => error === reason);
      else {
        const output = run();
        assert.equal(live, output.length * 2);
        totalCalls = calls;
      }
    }
    assert.equal(live, 0);
  }
});
