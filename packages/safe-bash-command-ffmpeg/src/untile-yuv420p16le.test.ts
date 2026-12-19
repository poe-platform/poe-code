import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

async function run(input: Buffer, size: string, filter: string) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p16le",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv420p16le", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(volume.readFileSync("/in"), input);
  return volume.readFileSync("/out");
}

// FFmpeg n7.0.2 vf_untile.c: cells are emitted row-first, each with Y, U, V planes.
// These sample indices describe a 4x4 sheet (16 Y words, four U, four V).
const sheet = Buffer.alloc(48);
for (let i = 0; i < 24; i++) sheet.writeUInt16LE(4097 + i * 2531, i * 2);
for (const [filter, indices] of [
  ["null", Array.from({ length: 24 }, (_, i) => i)],
  ["untile=1x1", Array.from({ length: 24 }, (_, i) => i)],
  ["untile=2x1", [0, 1, 4, 5, 8, 9, 12, 13, 16, 18, 20, 22, 2, 3, 6, 7, 10, 11, 14, 15, 17, 19, 21, 23]],
  ["untile=1x2", [0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 20, 21, 8, 9, 10, 11, 12, 13, 14, 15, 18, 19, 22, 23]],
  ["untile=2x2", [0, 1, 4, 5, 16, 20, 2, 3, 6, 7, 17, 21, 8, 9, 12, 13, 18, 22, 10, 11, 14, 15, 19, 23]]
] as const) {
  it(`preserves complete 16-bit YUV420 words with ${filter}`, async () => {
    const expected = Buffer.concat(indices.map(index => sheet.subarray(index * 2, index * 2 + 2)));
    assert.deepEqual(await run(Buffer.concat([sheet, sheet]), "4x4", filter), Buffer.concat([expected, expected]));
  });
}

it("extracts the exact 16-bit YUV420 words from a 4x2 sheet", async () => {
  assert.deepEqual(await run(Buffer.from("00100120018061eae02ef15513a44dee214e636d83bb7594", "hex"), "4x2", "untile=2x1"),
    Buffer.from("00100120e02ef155214e83bb018061ea13a44dee636d7594", "hex"));
});

it("does not restore stale 16-bit YUV420 planes after RGB filtering", async () => {
  assert.deepEqual(await run(sheet, "4x4", "format=rgba,negate,untile=1x1"),
    await run(sheet, "4x4", "format=rgba,negate"));
});
