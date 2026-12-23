import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete output hashes recorded with FFmpeg 7.0.2, G/B/R planes 0x33/0x66/0x99.
for (const [width, hash] of [
  [40, "ed16fc15884f2db5db40bc9f65510894c55b25572bf40b58958f7d2445ee4b5c"],
  [60, "85b9e730291bfbd0246357a1c466a289f4dadb5a4c227a89aefc4fb8015fd66f"]
] as const) {
  it(`bundled datascope preserves GBR plane order at ${width}x72`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new Uint8Array(192 * 3);
    input.fill(51, 0, 192);
    input.fill(102, 192, 384);
    input.fill(153, 384);
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrp",
          "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", `datascope=s=${width}x72`,
          "-fps_mode", "passthrough", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, width * 72 * 3);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally { await fs.destroy(); }
  });
}
