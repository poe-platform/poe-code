import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-curves-acv.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, independently checked against a natural cubic model.
// ACV v4 stores master/R/G/B curves and output/input coordinates, all big-endian.
for (const fixture of fixtures) {
  test(`bundled curves loads and composes ACV ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const files = Object.entries(fixture.files).map(([path, bytes]) =>
      [path, inflateSync(Buffer.from(bytes, "base64"))] as const);
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.output, "base64")));
    for (const [path, bytes] of files) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), bytes);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}

for (const fits of [false, true]) {
  test(`bundled ACV input budget includes both video and curve bytes: fits=${fits}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[2]!;
    let inputBytes = 0;
    for (const [path, encoded] of Object.entries(fixture.files)) {
      const bytes = inflateSync(Buffer.from(encoded, "base64"));
      inputBytes += bytes.length;
      await writeFuseFile(fs, path, bytes);
    }
    await writeFuseFile(fs, "/out", Buffer.from("keep"));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits: { maxInputBytes: inputBytes - (fits ? 0 : 1) } }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    if (fits) {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(output, inflateSync(Buffer.from(fixture.output, "base64")));
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("input limit exceeded"), stderr);
      assert.equal(output.toString(), "keep");
    }
    assert.equal(reserved, 0);
  });
}
