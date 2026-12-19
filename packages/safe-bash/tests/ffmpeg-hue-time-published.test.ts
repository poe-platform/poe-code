import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded independent FFmpeg WASM outputs: three 16x12 YUV444P frames at 4 fps,
// input byte i = (17*i+11)%256. Angles are 0/30/60, constant 40, and constant 25.
for (const [expressions, expectedHash] of [
  [["n*30", "pts*30", "t*120"], "2ddda69792cdb8e02ada79d298132012afed97fda931b6f394ccf9de686a9d4a"],
  [["r*10"], "e6fab4d8f874eaea8de796881988f7402c5806b63d938d67ace421fa6f2df171"],
  [["tb*100"], "2ca96f4f406d5ce37f674492fd652ae106e87db3519158ef682e2e8d2cbb528e"]
] as const) {
  for (const expression of expressions) {
    test(`bundled ffmpeg evaluates hue h=${expression} for every frame`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(Array.from({ length: 16 * 12 * 3 * 3 }, (_, i) => (17 * i + 11) % 256));
      await writeFuseFile(fs, "/in", input);
      const errors: Uint8Array[] = [];
      let reserved = 0;
      let peak = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x12",
          "-framerate", "4", "-i", "/in", "-vf", `hue=h=${expression}`,
          "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } },
        memoryBudget: {
          reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          }
        }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.ok(peak > 0, "command reserves its memory budget");
      assert.equal(reserved, 0, "command releases its memory reservation");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), expectedHash);
      for (let frame = 0; frame < 3; frame++) {
        const offset = frame * 16 * 12 * 3;
        assert.deepEqual(output.subarray(offset, offset + 16 * 12), input.subarray(offset, offset + 16 * 12),
          `frame ${frame} retains its luma bytes`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}
