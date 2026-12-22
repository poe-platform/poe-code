import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-eof.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 framecrc: ten main and five opaque overlay frames at 4 fps.
for (const [option, behavior] of [
  ["", "repeat"], ["repeat", "repeat"], ["0", "repeat"],
  ["endall", "endall"], ["1", "endall"], ["pass", "pass"], ["2", "pass"]
] as const) {
  test(`bundled ffmpeg overlay honors eof_action=${option || "default"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let peak = 0;
    try {
      const main = Buffer.from(reference.inputHex, "hex");
      const secondary = Buffer.from(reference.secondHex, "hex");
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/in2", secondary);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: reference.args.map(arg => option ? arg.replace("format=rgb[o]", `format=rgb:eof_action=${option}[o]`) : arg),
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: {
          reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          }
        }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), reference.expected[behavior]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
      assert.ok(peak > 0, "live buffers are charged to the memory budget");
      assert.equal(reserved, 0, "live buffer reservations are released");
    } finally { await fs.destroy(); }
  });
}
