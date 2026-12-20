import assert from "node:assert/strict";
import { it } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { image2Ast } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";
import cases from "./fixtures/png-icc.json" with { type: "json" };

// Recorded FFprobe 5.1.4 results; cICP precedence below follows FFmpeg n7.0.2.
for (const { name, inputHex, expected } of cases) {
  it(`reports PNG ICC frame metadata for ${name}`, () => {
    const result = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    assert.deepEqual(result.frames![0]!.side_data_list, expected);
    assert.equal(result.streams[0]!.side_data_list, undefined);
  });
}

function chunk(type: string, data: Uint8Array): Buffer {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length); bytes.write(type, 4); bytes.set(data, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}
const base = Buffer.from(cases[0]!.inputHex, "hex");
const profileEnd = 45 + base.readUInt32BE(33);
function profile(payload: Uint8Array): Buffer {
  return Buffer.concat([base.subarray(0, 33), chunk("iCCP", payload), base.subarray(profileEnd)]);
}

it("suppresses ICC side data when cICP is before or after the profile", () => {
  const cicp = chunk("cICP", Uint8Array.of(9, 16, 0, 1));
  for (const offset of [33, profileEnd]) {
    const bytes = Buffer.concat([base.subarray(0, offset), cicp, base.subarray(offset)]);
    assert.equal(image2Ast().probe(bytes, { showFrames: true }).frames![0]!.side_data_list, undefined);
  }
});

it("counts inflated bytes with bounded memory and retains only the profile label and size", () => {
  const bytes = profile(Buffer.concat([Buffer.from("large\0\0"), deflateSync(Buffer.alloc(1024 * 1024))]));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 256 * 1024 });
  assert.deepEqual(image2Ast().probe(bytes, { showFrames: true, budget }).frames![0]!.side_data_list,
    [{ side_data_type: "ICC profile", name: "large", size: 1024 * 1024 }]);
  assert.equal(budget.getStats().currentMemoryBytes, "large".length * 2 + 64);
  assert.throws(() => image2Ast().probe(bytes, { showFrames: true, limits: { maxMemoryBytes: 1024 } }), /maxMemoryBytes/);
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 30) throw new Error("ICC CPU budget"); };
  assert.throws(() => image2Ast().probe(bytes, { showFrames: true, budget }), /ICC CPU budget/);
  assert.equal(image2Ast().probe(bytes, { limits: { maxMemoryBytes: 1 } }).frames, undefined);
});

it("ignores malformed and late ICC chunks and releases temporary decoding memory", () => {
  for (const payload of [
    Buffer.from("profile"), Buffer.from("profile\0\x01bad"), Buffer.from("profile\0\0bad"),
    Buffer.concat([Buffer.from("profile\0\0"), deflateSync(Buffer.alloc(456)).subarray(0, -3)]),
    Buffer.concat([Buffer.from("x".repeat(80) + "\0\0"), deflateSync(Buffer.alloc(456))])
  ]) {
    const budget = new MediaBudgetTracker();
    assert.equal(image2Ast().probe(profile(payload), { showFrames: true, budget }).frames![0]!.side_data_list, undefined);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const late = Buffer.concat([base.subarray(0, 33), base.subarray(profileEnd, -12), base.subarray(33, profileEnd), base.subarray(-12)]);
  assert.equal(image2Ast().probe(late, { showFrames: true }).frames![0]!.side_data_list, undefined);
});
