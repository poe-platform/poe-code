import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: the same 550x32 gray frame passes through unchanged;
// only the sync initialization fraction determines whether line 6 is detected.
const input = inflateSync(Buffer.from(
  "eJzt0rEJADAIBECHyP5rZZ10KYMgRJC78gv/CyMAAADmWEn76s+yS9+y9yoqvT82Zzu6vxQAAAAAAAAAAAAAAABglgORUqx3",
  "base64"
));

for (const [spw, trace] of [
  [0.27, ["lavfi.readeia608.0.cc=0x4142", "lavfi.readeia608.0.line=6"]],
  [0.1, []]
] as const) {
  test(`bundled readeia608 initializes sync detection with spw=${spw}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "550x32", "-framerate", "4", "-i", "/in", "-vf",
        `readeia608=spw=${spw},metadata=mode=print`, "-fps_mode", "passthrough",
        "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const metadata = stderr.split("\n").filter(line => line.includes("lavfi.readeia608."))
      .map(line => line.slice(line.indexOf("lavfi.readeia608.")));
    assert.deepEqual(metadata, trace);
    assert.ok(checks > 1);
    assert.ok(peak > 0 && peak <= 512 * 1024 * 1024 + 2 * 65536);
    assert.equal(reserved, 0);
  });
}
