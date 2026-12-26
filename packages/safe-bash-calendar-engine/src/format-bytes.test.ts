import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { DateFormatMemory, formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC");

// Recorded GNU date outputs. Format syntax is ASCII; literals retain their bytes.
for (const [input, expected] of [
  ["41ff422546fe43", "41ff42313937302d30312d3031fe430a"],
  ["25ff2546", "25ff313937302d30312d30310a"],
  ["ff255f3564fe", "ff2020202031fe0a"],
  ["c3a92546", "c3a9313937302d30312d30310a"],
  ["ff25", "ff250a"],
  ["ff25357cfe", "ff25357cfe0a"],
]) {
  test(`formatter preserves raw bytes ${input}`, () => {
    const bytes = Buffer.from(input!, "hex");
    assert.deepEqual(formatDate(bytes, 0n, zone, settings({}).limits), new Uint8Array(Buffer.from(expected!, "hex")));
    const maxOutputBytes = expected!.length / 2;
    assert.deepEqual(formatDate(bytes, 0n, zone, settings({ limits: { maxOutputBytes } }).limits), new Uint8Array(Buffer.from(expected!, "hex")));
    assert.throws(() => formatDate(bytes, 0n, zone, settings({ limits: { maxOutputBytes: maxOutputBytes - 1 } }).limits), { code: "EFBIG" });
  });
}

test("raw formatting retains only the returned byte buffer and releases denied allocations", () => {
  const format = Buffer.from("ff25632025455920254f64fe", "hex");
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
      const run = () => formatDate(format, 0n, zone, settings({}).limits, "ja_JP", undefined, undefined, memory);
      if (denyAt) assert.throws(run, error => error === reason);
      else {
        const output = run();
        assert.equal(live, output.length);
        totalCalls = calls;
        assert.equal(output[0], 255);
        assert.equal(output.at(-2), 254);
        assert.ok(new TextDecoder().decode(output).includes("昭和"));
      }
    }
    assert.equal(live, 0);
  }
});

test("raw formatter preserves execution budget denial", () => {
  const reason = { budget: true };
  let checks = 0;
  assert.throws(() => formatDate(Buffer.from("%s".repeat(100)), 0n, zone, settings({}).limits,
    "C", undefined, () => { if (++checks === 20) throw reason; }), error => error === reason);
});
