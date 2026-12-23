import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-mjpeg-rgb24.json" with { type: "json" };

const frames = reference.frames.map(frame => ({
  sampling: frame.sampling,
  input: Buffer.from(frame.inputHex, "hex"),
  rgb: Buffer.from(frame.rgbHex, "hex")
}));
const subsampled = frames.filter(frame => frame.sampling === "4:2:0");

for (const [index, frame] of [...frames, {
  sampling: "concatenated 4:2:0",
  input: Buffer.concat(subsampled.map(frame => frame.input)),
  rgb: Buffer.concat(subsampled.map(frame => frame.rgb))
}].entries()) {
  test(`bundled FFmpeg reconstructs ${frame.sampling} MJPEG RGB24 pixels (${index})`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, peak = 0, checks = 0, stderr = "";
    try {
      await writeFuseFile(fs, "/in", frame.input);
      const result = await createFfmpegCommand({ limits: {
        maxInputBytes: 1048576, maxOutputBytes: 1048576
      } }).execute({
        command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, (index === frames.length ? subsampled.length : 1) * 8 * 8 * 3);
      assert.deepEqual(output, frame.rgb);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), frame.input);
      assert.ok(peak > frame.input.length, "accounts for runtime and frame storage");
      assert.ok(checks > 1, "checks execution budgets");
      assert.equal(reserved, 0, "releases frame and runtime memory");
    } finally { await fs.destroy(); }
  });
}
