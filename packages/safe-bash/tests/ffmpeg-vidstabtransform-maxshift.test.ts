import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-vidstabtransform-maxshift.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: unlimited translation and maxshift=1.
for (const fixture of fixtures) test(`bundled vidstabtransform matches native translation: ${fixture.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [name, bytes] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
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
  const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
  assert.equal(output.length, 96 * 64 * 6);
  assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
  for (const [name, bytes] of Object.entries(fixture.files)) {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
  }
});
