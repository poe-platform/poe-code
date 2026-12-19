import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Three 4x4 gray16le frames and byte-exact FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) output.
const gray = Buffer.from(
  "0000c41d7a42226ebca048dac61a366298b0ec0532626ac5942fb0a0be18be97630e272cdd50857c1fafabe829299970fbbe4f149570cdd3f73d13af212721a6c61c8a3a405fe88a82bd0ef78c37fc7e5ecdb222f87e30e25a4c76bd843584b4", "hex");

async function run(input: Buffer, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format gray16le -video_size ${size} -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt gray16le -f rawvideo /out`);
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

for (const [options, expected] of [
  ["planes=1:scale=0.25:delta=3", "0300ca01b401790dc2198216460a481a331754186318141b37064d119d090621"],
  ["planes=15:scale=0.5:delta=-3", "00008c035f03ea1a7c33fb2c841488345d2ea030be301f36650c922231130342"],
  ["planes=1:scale=4:delta=-3", "0000791c101b6ad7ffffffff38a4ffffffffffffffffffff3f63ffffa499ffff"]
] as const) {
  test(`bundled scharr retains 16-bit magnitudes, borders and clipping with ${options}`, async () => {
    assert.deepEqual(await run(gray, "4x4", `scharr=${options}`), Buffer.from(expected.repeat(3), "hex"));
  });
}

// Distinct samples in three odd-sized frames, including both ends of the 16-bit range.
const odd = Buffer.alloc(7 * 5 * 2 * 3);
for (let frame = 0; frame < 3; frame++) {
  for (let sample = 0; sample < 35; sample++) {
    const value = sample === 0 ? 0 : sample === 1 ? 65535
      : (frame * 1237 + sample * 9419 + sample * sample * 997) % 65536;
    odd.writeUInt16LE(value, (frame * 35 + sample) * 2);
  }
}

// Complete output hashes recorded independently with @ffmpeg/core 0.12.10.
for (const [options, hash] of [
  ["planes=1:scale=0.25:delta=3", "7c799a05c05e3553cf77feea37b15a6587c87c8918edc4d24bd6c66efa4814d2"],
  ["planes=15:scale=0.5:delta=-3", "8fcb41f3b5b0471f2126fdb9d6d5e17c5c2510f20eb3f36006702680cacb82d3"]
] as const) {
  test(`bundled scharr matches 7x5 gray16le edges across three frames with ${options}`, async () => {
    const output = await run(odd, "7x5", `scharr=${options}`);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

for (const filter of ["null", "scharr=planes=0"]) {
  test(`bundled ${filter} preserves every 16-bit grayscale sample`, async () => {
    assert.deepEqual(await run(odd, "7x5", filter), odd);
  });
}
