import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: 5100 stereo PCM16 frames at 44100 Hz, with a
// valid HDCD type A control packet at the start of each channel.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-hdcd-timer.json.gz", import.meta.url
))).toString()) as {
  inputHex: string;
  cases: { filter: string; exitCode: number; expectedHex: string }[];
};

test("bundled HDCD analysis applies code-detect timer expiry across audio packets", async t => {
  const outputs: Buffer[] = [];
  for (const recorded of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    let stderr = "";
    let checks = 0;
    let reserved = 0;
    let peakReserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "repeat+info", "-y", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
        "-af", recorded.filter, "-f", "s32le", "/out"],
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
    assert.ok(stderr.includes("HDCD detected: yes, peak_extend: never enabled, max_gain_adj: -7.0 dB"), stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(recorded.expectedHex, "hex"), recorded.filter);
    assert.ok(checks > 1, "checks the CPU budget during execution");
    assert.ok(peakReserved > 0, "accounts for runtime memory");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.push(output);
  }
  const [defaultTimer, shortTimer] = outputs as [Buffer, Buffer];
  assert.equal(defaultTimer.length, 5100 * 2 * 4);
  let firstDifference = -1;
  let differences = 0;
  for (let offset = 0; offset < defaultTimer.length; offset += 4) {
    if (defaultTimer.readInt32LE(offset) === shortTimer.readInt32LE(offset)) continue;
    if (firstDifference < 0) firstDifference = offset / 8;
    differences++;
  }
  assert.equal(firstDifference, 4096, "expiry changes the envelope from frame 4096");
  assert.equal(differences, 1992, "expiry changes 1992 signed PCM32 samples");
});
