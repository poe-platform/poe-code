import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeAudio } from "./index.js";

const pcm = Float32Array.from({ length: 11025 }, (_, i) => 0.4 * Math.sin(i * 0.1));

for (const stage of ["before encoding", "between frames", "after the last packet"] as const) {
  it(`stops MP3 encoding when CPU time expires ${stage}`, t => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const start = Date.now();
    const budget = {
      checkCpu() {
        if (Date.now() > start) throw new Error("maxCpuMs exceeded");
      }
    };
    const slice = Uint8Array.prototype.slice;
    let copies = 0;
    t.mock.method(Uint8Array.prototype, "slice", function (this: Uint8Array, ...args: Parameters<typeof slice>) {
      copies++;
      return slice.apply(this, args);
    });
    const expected = encodeAudio("mp3", 44100, [pcm]);
    const totalCopies = copies;
    copies = 0;
    let frames = 0;
    t.mock.method(pcm, "subarray", (...args: Parameters<typeof pcm.subarray>) => {
      frames++;
      if (stage === "between frames") now = 1;
      return Float32Array.prototype.subarray.apply(pcm, args);
    });
    if (stage === "before encoding") now = 1;
    if (stage === "after the last packet") {
      t.mock.method(Uint8Array.prototype, "slice", function (this: Uint8Array, ...args: Parameters<typeof slice>) {
        if (++copies === totalCopies) now = 1;
        return slice.apply(this, args);
      });
    }
    assert.throws(() => encodeAudio("mp3", 44100, [pcm], undefined, undefined, budget), /maxCpuMs/);
    if (stage === "before encoding") assert.equal(frames, 0);
    if (stage === "between frames") assert.equal(frames, 1);
    t.mock.restoreAll();
    // A cancelled run releases its native encoder and leaves later output intact.
    assert.deepEqual(encodeAudio("mp3", 44100, [pcm]), expected);
  });
}
