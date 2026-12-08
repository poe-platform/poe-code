import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

for (const [beta, center] of [
  ["2.5", [236, -242, 245, 7971, 245, -242, 236]],
  ["2", [238, -243, 246, 7982, 246, -243, 238]],
  ["16", [187, -218, 239, 7946, 239, -218, 187]],
  ["9", [211, -229, 242, 7946, 242, -229, 211]],
  ["invalid", undefined],
  ["1", undefined],
  ["16.1", undefined],
  ["Infinity", undefined],
  ["NaN", undefined],
  [" ", undefined],
  ["", undefined]
] as const) {
  it(`applies Kaiser beta ${beta || "missing"} to resampling`, async () => {
    const pcm = Buffer.alloc(512);
    pcm.writeInt16LE(16384, 256);
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.pcm", pcm);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "/in.pcm",
        "-ar", "8000", "-kaiser_beta", ...(beta ? [beta, "-f", "s16le", "/out.pcm"] : [])],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    if (!center) {
      assert.equal(result.exitCode, 8);
      assert.ok(stderr.includes("kaiser_beta must be"), stderr);
      assert.equal(volume.existsSync("/out.pcm"), false);
      return;
    }
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out.pcm") as Buffer;
    assert.equal(output.length / 2, 128);
    assert.deepEqual(Array.from({ length: 7 }, (_, i) => output.readInt16LE((61 + i) * 2)), center);
  });
}
