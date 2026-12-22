import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 results for 256 stereo PCM16 frames at 44100 Hz.
// HDCD produces PCM32; encoding PCM16 requires graph-level auto conversion.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-hdcd-autoconvert.json.gz", import.meta.url
))).toString()) as {
  inputHex: string;
  cases: { args: string[]; exitCode: number; expectedHex: string }[];
};

for (const recorded of fixture.cases) {
  const filter = recorded.args[recorded.args.indexOf("-af") + 1]!;
  test(`bundled ${filter} honors PCM16 encoder format negotiation`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    let stderr = "";
    let checks = 0;
    let reserved = 0;
    let peakReserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recorded.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, recorded.exitCode, stderr);
    if (recorded.exitCode === 0) {
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 256 * 2 * 2);
      assert.deepEqual(output, Buffer.from(recorded.expectedHex, "hex"));
    } else {
      assert.ok(stderr.includes("do not have a common format and automatic conversion is disabled"), stderr);
      await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
    }
    assert.ok(checks > 1, "checks the CPU budget during execution");
    assert.ok(peakReserved > 0, "accounts for runtime memory");
    assert.equal(reserved, 0, "releases runtime memory after success or format rejection");
  });
}
