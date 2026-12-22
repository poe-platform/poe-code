import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// First 32 samples of recorded FFmpeg 7.0.2 PCM input/output with volume=0.5.
// This ordinary input checks option acceptance, not drift correction.
const input = "000010050b0ada0e6913a417791bd71eb021f823a425ad260f27c926db254a241b225a1f111c4e182314a10fdb0ae605d800c6fbc6f6eff154ed09e922e5afe1";
const expected = "0000880206056d07b409d20bbc0d6c0fd810fc11d212561388136413ee1225120e11ad0f080e270c120ad0076e05f3026c00e3fd63fbf8f8aaf684f491f2d8f0";

for (const threshold of ["0.1", "0.01", "unused"]) {
  for (const beforeInput of [true, false]) {
    it(`accepts deprecated adrift_threshold=${threshold} ${beforeInput ? "before" : "after"} input without changing PCM`, async () => {
      const files = new Map([["/in", Buffer.from(input, "hex")]]);
      const option = ["-adrift_threshold", threshold];
      let stderr = "";
      const result = await executeWithFiles(createFfmpegCommand(), {
        args: ["-v", "error", "-y", ...(beforeInput ? option : []),
          "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          ...(!beforeInput ? option : []), "-af", "volume=0.5", "-t", "1.7", "-f", "s16le", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, files);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.from(files.get("/out")!).toString("hex"), expected);
    });
  }
}

it("warns about the deprecated option and still requires its argument", async () => {
  for (const value of ["0.01", undefined]) {
    let stderr = "";
    const files = new Map([["/in", Buffer.from(input, "hex")]]);
    const result = await executeWithFiles(createFfmpegCommand(), {
      args: ["-v", "warning", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-f", "s16le", "/out", "-adrift_threshold", ...(value === undefined ? [] : [value])],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    if (value === undefined) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("Missing argument for option 'adrift_threshold'"), stderr);
      assert.equal(files.has("/out"), false);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.ok(stderr.includes("Option -adrift_threshold is deprecated and has no effect"), stderr);
      assert.equal(Buffer.from(files.get("/out")!).toString("hex"), input);
    }
  }
});
