import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: one gray frame, with a dark sample interrupting
// the first caption clock pulse. Both modes preserve every input pixel.
const input = Buffer.alloc(550 * 32);
const line = input.subarray(550 * 6, 550 * 7);
line.fill(20);
for (let x = 40; x <= 160; x += 20) line.fill(215, x, x + 10);
for (const [start, end] of [[210, 250], [350, 370], [410, 430], [510, 530]]) {
  line.fill(215, start, end);
}
line[45] = 20;

for (const lp of [0, 1]) {
  test(`bundled readeia608 ${lp ? "recovers" : "rejects"} the interrupted clock with lp=${lp}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info",
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "550x32", "-framerate", "4", "-i", "/in",
        "-vf", `readeia608=lp=${lp},metadata=mode=print`,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    const metadata = stderr.split("\n").filter(value => value.includes("lavfi.readeia608."))
      .map(value => value.slice(value.indexOf("lavfi.readeia608.")));
    assert.deepEqual(metadata, lp ? ["lavfi.readeia608.0.cc=0x4142", "lavfi.readeia608.0.line=6"] : []);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024 && peak < 513 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
