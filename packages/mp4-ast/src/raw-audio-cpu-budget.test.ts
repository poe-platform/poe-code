import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { parseWav } from "./containers/adapters.js";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const input = Buffer.alloc(44 + 4224 * 2);
Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex").copy(input);
for (let i = 0; i < 4224; i++) input.writeInt16LE(2 * (i - 2112), 44 + i * 2);
const doc = parseWav(input);

// Recorded native FFmpeg 7.0.2 output for the 4224-sample mono PCM16 WAV.
for (const [format, hash] of [
  ["s16be", "77f8654300e9cf7c410930a935c8ba709ada1fbc8ab0cd14f2700e533d88c77f"],
  ["s16le", "a2f6fadd54a75b2fac52b7a60151ffa2fcf033094bbd5a37883f3c4294960772"]
]) {
  const plugin = rawAudioAsts().find(ast => ast.id === format)!;

  it(`retains exact ${format} output within the CPU budget`, () => {
    const output = plugin.serialize(doc, { limits: { maxCpuMs: 1000 } });
    assert.equal(output.length, 8448);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });

  it(`rejects ${format} with an exhausted CPU budget`, t => {
    let now = 0;
    t.mock.method(Date, "now", () => now += 2);
    assert.throws(() => plugin.serialize(doc, { limits: { maxCpuMs: 1 } }), { limitName: "maxCpuMs" });
  });

  it(`rejects ${format} with a negative CPU budget without clock mocking`, () => {
    assert.throws(() => plugin.serialize(doc, { limits: { maxCpuMs: -1 } }), { limitName: "maxCpuMs" });
  });

  for (const expireAt of [1, 4224]) {
    it(`stops ${format} when CPU expires at sample ${expireAt} and releases output memory`, t => {
      let now = 0, written = 0;
      t.mock.method(Date, "now", () => now);
      const budget = new MediaBudgetTracker({ maxCpuMs: 1 });
      budget.allocateMemory(3);
      const setInt16 = DataView.prototype.setInt16;
      t.mock.method(DataView.prototype, "setInt16", function (this: DataView, offset: number, value: number, le?: boolean) {
        if (++written === expireAt) now = 2;
        setInt16.call(this, offset, value, le);
      });
      assert.throws(() => plugin.serialize(doc, { budget }), { limitName: "maxCpuMs" });
      assert.equal(budget.getStats().currentMemoryBytes, 3);
      assert.ok(written >= expireAt && written <= (expireAt === 1 ? 4096 : 4224));
    });
  }
}
