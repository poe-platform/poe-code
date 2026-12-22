import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2, recorded twice: six-column absolute transforms with smoothing=0,
// with and without tripod=1. Source x offsets are [0, 2, 4, 2, 0, -2].
const fixture: {
  inputHex: string;
  outputHex: string;
  files: Record<string, string>;
  cases: { name: string; args: string[] }[];
} = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vidstabtransform-legacy.json.gz", import.meta.url))).toString());

for (const recording of fixture.cases) {
  test(`bundled FFmpeg matches native ${recording.name} six-column transforms`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    for (const [path, contents] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    let stderr = "", reserved = 0, peak = 0, checks = 0;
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    for (const [path, contents] of Object.entries(fixture.files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), contents);
    }
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
