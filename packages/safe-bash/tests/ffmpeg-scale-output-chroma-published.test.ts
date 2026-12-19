import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-scale-output-chroma.json" with { type: "json" };

async function scale(input: Uint8Array, size: string, filter: string, entrypoint = "-vf") {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
        "-video_size", size, "-i", "/in", entrypoint, filter,
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: AbortSignal.timeout(10000),
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(peak > 0, "scaling reserves caller memory");
    assert.equal(reserved, 0, "scaling releases caller memory");
    return await readFuseFile(fs, "/out");
  } finally { await fs.destroy(); }
}

for (const options of ["out_v_chr_pos=128", "out_h_chr_pos=0", "out_h_chr_pos=0:out_v_chr_pos=128"]) {
  test(`bundled scale preserves dimensions and samples for ${options}`, async () => {
    const input = Uint8Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216);
    assert.deepEqual(await scale(input, "8x6", `scale=${options}`), input);
  });
}

for (const { filter, hex } of reference.outputs) {
  test(`bundled ${filter} matches recorded native chroma resampling`, async () => {
    const input = Uint8Array.from(Buffer.from(reference.inputHex, "hex"));
    const output = await scale(input, "12x12", filter);
    const expected = Buffer.from(hex, "hex");
    assert.equal(output.length, expected.length);
    // Native FFmpeg 7.0.2 and Wasm swscale can round coefficients one level apart.
    for (const [i, value] of output.entries()) {
      assert.ok(Math.abs(value - expected[i]!) <= 1, `sample ${i}: ${value} vs ${expected[i]}`);
    }
  });
}

test("bundled complex scale applies output chroma positions", async () => {
  const input = Uint8Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216);
  assert.deepEqual(await scale(input, "8x6", "[0:v]scale=out_h_chr_pos=0:out_v_chr_pos=128", "-filter_complex"), input);
});
