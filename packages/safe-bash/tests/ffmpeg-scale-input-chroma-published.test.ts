import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";
import references from "./fixtures/ffmpeg-scale-input-chroma.json" with { type: "json" };

async function scale(input: Buffer, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format yuv420p -video_size ${size} -i /in -vf ${filter} -pix_fmt yuv420p -f rawvideo /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
}

for (const control of ["in_v_chr_pos=128", "in_h_chr_pos=0", "in_h_chr_pos=256:in_v_chr_pos=0"]) {
  test(`bundled scale=${control} preserves geometry and every input sample`, async () => {
    const input = Buffer.from(Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216));
    assert.deepEqual(await scale(input, "8x6", `scale=${control}`), input);
  });
}

// Recorded native FFmpeg 7.0.2: input offsets are in 1/256 of the luma grid.
for (const { filter, hex } of references.outputs) {
  test(`bundled ${filter} matches recorded chroma samples`, async () => {
    const output = await scale(Buffer.from(references.input, "hex"), "12x12", filter);
    const expected = Buffer.from(hex, "hex");
    assert.equal(output.length, expected.length);
    // Native SIMD and Wasm swscale round some luma samples one level apart.
    for (let i = 0; i < 24 * 24; i++) assert.ok(Math.abs(output[i]! - expected[i]!) <= 1, `luma sample ${i}`);
    assert.deepEqual(output.subarray(24 * 24), expected.subarray(24 * 24));
  });
}

test("bundled input chroma positions work through the command SDK", async () => {
  const input = Buffer.from(references.input, "hex");
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "12x12",
        "-i", "/in", "-vf", references.outputs[1]!.filter, "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output.subarray(24 * 24), Buffer.from(references.outputs[1]!.hex, "hex").subarray(24 * 24));
  } finally {
    await fs.destroy();
  }
});
