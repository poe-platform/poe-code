import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2, recorded twice: accuracy=7 selects 5,4,5,5,6 local motions.
// The command package tests the full search-option matrix.
const fixture: {
  inputHex: string;
  cases: { name: string; args: string[]; motions: string }[];
} = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vidstabdetect-search.json.gz", import.meta.url))).toString());
const input = Buffer.from(fixture.inputHex, "hex");

for (const recording of fixture.cases) {
  test(`bundled vidstabdetect ${recording.name} matches recorded search fields and unchanged video`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(Buffer.from(await readFuseFile(fs, "/moves.trf")).toString(), recording.motions);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
