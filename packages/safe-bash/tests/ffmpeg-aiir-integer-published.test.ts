import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-aiir-integer.json" with { type: "json" };

// Complete stereo PCM16 recordings from FFmpeg 7.0.2. Integer processing differs
// from the default double recurrence at 428 of the 1026 output samples.
for (const precision of ["precision=i16", "e=i16", ""] as const) {
  test(`bundled aiir matches recorded ${precision || "double control"} recurrence`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recorded.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", `aiir=zeros=0.5 0.25:poles=1 -0.5:format=tf:process=d:normalize=0${precision ? `:${precision}` : ""}`,
        "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, 2052);
    assert.deepEqual(Buffer.from(output), Buffer.from(precision ? recorded.integerHex : recorded.doubleHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
