import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: pass, nearest and repeatlast=0, at equal and differing rates.
// At 4/3 fps, secondary ticks [0, 1, 3, 4] select [0, 1, 1, 2, 3], then EOF.
// Nearest keeps the earlier secondary at the midpoint (main tick 2).
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-overlay-pass.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; expected: string;
}[];

for (const fixture of cases) {
  test(`bundled overlay uses the pass-through clock: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const main = Buffer.from(fixture.inputHex, "hex"), secondary = Buffer.from(fixture.secondHex, "hex");
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", secondary);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), fixture.expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
