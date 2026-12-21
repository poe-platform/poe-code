import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg distinguishes read-only ReplayGain measurements from unknown options", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(1025 * 16));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
  for (const [option, status, reason] of [
    ["track_gain", 234, "Invalid argument"],
    ["track_peak", 234, "Invalid argument"],
    ["unknown", 8, "Option not found"]
  ] as const) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "f64le", "-ar", "48000", "-ac", "2",
        "-i", "/in", "-af", `replaygain=${option}=1`, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, status, stderr);
    assert.ok(stderr.includes(`Error applying option '${option}' to filter 'replaygain': ${reason}`), stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
  }
});
