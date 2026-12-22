import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: 256 stereo PCM16 frames with one valid HDCD A packet per
// channel and different target gains. Both processing modes emit identical PCM.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-hdcd-stereo.json.gz", import.meta.url
))).toString()) as {
  inputHex: string;
  expectedHex: string;
  cases: { args: string[]; exitCode: number; summary: string }[];
};

for (const recorded of fixture.cases) {
  const filter = recorded.args[recorded.args.indexOf("-af") + 1]!;
  test(`bundled ${filter} preserves encoded samples and final detection summary`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peakReserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recorded.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, recorded.exitCode, stderr);
    const summaries = stderr.split("\n").filter(line => line.includes("HDCD detected:"))
      .map(line => line.slice(line.indexOf("HDCD detected:")));
    // The initialization diagnostic also says "no"; check the final summary.
    assert.equal(summaries.length, 2, stderr);
    assert.equal(summaries[0], "HDCD detected: no");
    assert.equal(summaries.at(-1), recorded.summary, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "checks the CPU budget during execution");
    assert.ok(peakReserved > 0, "accounts for runtime memory");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
