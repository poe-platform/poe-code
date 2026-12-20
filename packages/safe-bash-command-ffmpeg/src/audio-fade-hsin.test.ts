import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// Recorded FFmpeg 7.0.2 output at a double-to-PCM16 rounding boundary.
for (const graph of [false, true]) {
  it(`afade hsin matches native double input to s16le (graph=${graph})`, async () => {
    const input = Buffer.alloc(64 * 8);
    input.writeDoubleLE(0.016680990222520394, 26 * 8);
    const fs = Volume.fromJSON({ "/in.raw": input });
    const filter = `afade=t=in:ss=6:ns=17:c=qsin:silence=0.75:unity=0.25,afade=t=out:ss=18:ns=29:c=hsin:silence=0.125:unity=0.875`;
    const output: Uint8Array[] = [];
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "f64le", "-ar", "11025", "-ac", "1", "-i", "/in.raw",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "pipe:1"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, fs);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    const reference = Buffer.alloc(64 * 2);
    reference.writeInt16LE(101, 26 * 2);
    assert.deepEqual(Buffer.concat(output), reference);
  });
}
