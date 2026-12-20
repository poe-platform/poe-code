import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 and 5.1.4 WASM emit positive zero for fixed integer results.
for (const [format, input, filter, expected] of [
  ["s32le", "00000080ffffffff0000000001000000", "0:precision=fixed", [0, 0, 0, 0]],
  ["s32le", "00000080ffffffff0000000001000000", "-4:precision=fixed", [0, 0, 0, 0]],
  ["s32le", "00000080ffffffff0000000001000000", "1:precision=fixed", [-1, -1 / 2147483648, 0, 1 / 2147483648]],
  ["s32le", "0000008000000040", "2:precision=fixed", [-1, 2147483647 / 2147483648]],
  ["s16le", "0080ffff00000100", "0:precision=fixed", [0, 0, 0, 0]],
  ["s16le", "0080ffff00000100", "-4:precision=fixed", [0, 0, 0, 0]],
  ["s32le", "00000080ffffffff0000000001000000", "0:precision=float", [-0, -0, 0, 0]],
  ["s32le", "00000080ffffffff0000000001000000", "0:precision=double", [-0, -0, 0, 0]],
  ["s32le", "00000080ffffffff0000000001000000", "-4:precision=double", [4, 4 / 2147483648, -0, -4 / 2147483648]]
] as const) {
  it(`preserves raw float output bits for ${format} volume=${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", format, "-ar", "16000", "-ac", "1", "-i", "/in",
        "-af", `volume=${filter}`, "-f", "f64le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const bytes = Buffer.alloc(expected.length * 8);
    expected.forEach((sample, index) => bytes.writeDoubleLE(sample, index * 8));
    assert.deepEqual(volume.readFileSync("/out"), bytes);
  });
}
