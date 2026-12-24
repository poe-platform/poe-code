import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-showcqt-axisfile.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 output; no native reference execution in CI.
test("bundled showcqt composites a local P6 axis image only into rows 40–55", async t => {
  const outputs: Buffer[] = [];
  for (const fixture of fixtures) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const files = { "/in": fixture.input, ...fixture.files };
    for (const [path, value] of Object.entries(files)) {
      await writeFuseFile(fs, path, gunzipSync(Buffer.from(value, "base64")));
    }
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, gunzipSync(Buffer.from(fixture.native, "base64")), fixture.name);
    for (const [path, value] of Object.entries(files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), gunzipSync(Buffer.from(value, "base64")));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  const [off, image] = outputs;
  assert.deepEqual(image!.subarray(0, 40 * 384 * 3), off!.subarray(0, 40 * 384 * 3));
  assert.deepEqual(image!.subarray(56 * 384 * 3), off!.subarray(56 * 384 * 3));
  assert.deepEqual(image!.subarray(40 * 384 * 3, 56 * 384 * 3), Buffer.alloc(16 * 384 * 3, Buffer.from([17, 93, 169])));
});
