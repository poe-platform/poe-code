import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: two 16x12 YUV444P frames at 2 fps, all planes varied.
const recording = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-colormatrix-smpte240m.json.gz", import.meta.url
))).toString()) as { inputHex: string; cases: { name: string; args: string[]; expectedHex: string }[] };

for (const fixture of recording.cases) {
  test(`bundled colormatrix preserves native samples: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 2 * 16 * 12 * 3);
    assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak >= 512 * 1024 * 1024, "reserves the worker heap and frame storage");
    assert.ok(checks > 1, "meters execution while processing samples");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}

test("bundled SMPTE240M conversion preserves dimensions, frame count and timing", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
  const args = [...recording.cases[0]!.args];
  args.splice(-2, 2, "framecrc", "pipe:1");
  let stdout = "", stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const lines = stdout.trim().split("\n");
  assert.ok(lines.includes("#dimensions 0: 16x12"), stdout);
  assert.ok(lines.includes("#tb 0: 1/2"), stdout);
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
    line.split(",").slice(0, 5).map(value => Number(value.trim()))), [
    [0, 0, 0, 1, 576], [0, 1, 1, 1, 576]
  ]);
});
