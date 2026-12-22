import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PCM: 960 stereo frames at 8 kHz, two tones with
// deterministic low-level variation at four amplitudes; no native tools at runtime.
const input = readFileSync(new URL("./fixtures/ffmpeg-adynamicequalizer-threshold-input.s16le", import.meta.url));
for (const precision of ["", "auto", "float", "double"]) {
  test(`bundled adynamicequalizer threshold=20 matches native ${precision || "default"} PCM`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const filter = `adynamicequalizer=threshold=20:attack=1:release=5${precision ? `:precision=${precision}` : ""}`;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", filter, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data) { stderr += new TextDecoder().decode(data); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = readFileSync(new URL(
      `./fixtures/ffmpeg-adynamicequalizer-threshold-${precision === "double" ? "double" : "float"}.s16le`, import.meta.url));
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(actual.readInt16LE(2318), expected.readInt16LE(2318), "right channel, frame 579");
    assert.deepEqual(actual, expected);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
