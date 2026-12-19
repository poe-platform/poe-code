import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Three 4x4 gray16le frames and byte-exact @ffmpeg/core 0.12.10 output.
const gray = Buffer.from(
  "0000c41d7a42226ebca048dac61a366298b0ec0532626ac5942fb0a0be18be97630e272cdd50857c1fafabe829299970fbbe4f149570cdd3f73d13af212721a6c61c8a3a405fe88a82bd0ef78c37fc7e5ecdb222f87e30e25a4c76bd843584b4", "hex");
const grayEdges = Buffer.from(
  "0300bc64e64f475d77409a759659bd942f72ee91651fd59d455a79429f58e5c2".repeat(3), "hex");

// Three odd-sized YUV444 frames with distinct full-depth samples in every plane.
const yuv = Buffer.alloc(7 * 5 * 3 * 2 * 3);
for (let frame = 0; frame < 3; frame++) {
  for (let plane = 0; plane < 3; plane++) {
    for (let sample = 0; sample < 35; sample++) {
      const value = sample === 0 ? 0 : sample === 1 ? 65535
        : (frame * 1237 + plane * 9377 + sample * 9419 + sample * sample * 997) % 65536;
      yuv.writeUInt16LE(value, ((frame * 3 + plane) * 35 + sample) * 2);
    }
  }
}

async function run(input: Buffer, format: string, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format ${format} -video_size ${size} -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt ${format} -f rawvideo /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return output;
  } finally {
    await fs.destroy();
  }
}

test("bundled prewitt retains 16-bit gray magnitudes and borders across three frames", async () => {
  assert.deepEqual(await run(gray, "gray16le", "4x4", "prewitt=planes=1:scale=0.5:delta=3"), grayEdges);
});

// Recorded independently with @ffmpeg/core 0.12.10 (FFmpeg 5.1.4 Wasm).
for (const [options, hash] of [
  ["planes=2:scale=0.5:delta=3", "45c6a4979ded18d6b4f77035f1ff817d23fafbd2008003eae1d70821a8764c6a"],
  ["scale=0.25:delta=-3", "afd8a6626a07e7f3176c204307431aa49e85026872926e8ed5808d1ce6748170"]
] as const) {
  test(`bundled prewitt matches full-depth 7x5 YUV444 edges with ${options}`, async () => {
    const output = await run(yuv, "yuv444p16le", "7x5", `prewitt=${options}`);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    if (options.startsWith("planes=2:")) {
      for (let frame = 0; frame < 3; frame++) {
        for (const plane of [0, 2]) {
          const offset = (frame * 3 + plane) * 70;
          assert.deepEqual(output.subarray(offset, offset + 70), yuv.subarray(offset, offset + 70));
        }
      }
    }
  });
}

for (const [format, size, input] of [["gray16le", "4x4", gray], ["yuv444p16le", "7x5", yuv]] as const) {
  for (const filter of ["null", "prewitt=planes=0", "prewitt=planes=8:scale=0.5:delta=3"]) {
    test(`bundled ${filter} preserves every ${format} sample`, async () => {
      assert.deepEqual(await run(input, format, size, filter), input);
    });
  }
}
