import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-deblock.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 results: moving rectangles and a textured five-frame sequence.
for (const fixture of cases) {
  test(`bundled deblock matches native output through EOF: ${fixture.name}`, async () => {
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = gunzipSync(Buffer.from(fixture.expected, "base64"));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, expected);
      assert.equal(output.length, input.length);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }]) {
  test(`bundled deblock retains ${Object.keys(limits)[0]}`, async t => {
    const fixture = cases[3]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", gunzipSync(Buffer.from(fixture.input, "base64")));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);
  });
}

test("bundled deblock checks work and preserves cancellation while releasing memory", async t => {
  const fixture = cases[3]!;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", gunzipSync(Buffer.from(fixture.input, "base64")));
  const controller = new AbortController();
  const reason = new Error("stop deblock");
  let reserved = 0, checks = 0;
  const result = createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args.map(arg => arg === "/out" ? "pipe:1" : arg),
    fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.ok(reserved > 0); controller.abort(reason); } },
    stderr: { async write() {} }, checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  await assert.rejects(Promise.resolve(result), error => error === reason);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});

test("bundled deblock admits its bounded memory before allocating worker buffers", async t => {
  const fixture = cases[3]!;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", gunzipSync(Buffer.from(fixture.input, "base64")));
  const reason = new Error("deblock memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  const result = createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  });
  await assert.rejects(Promise.resolve(result), error => error === reason);
  assert.equal(allocations, 0);
});
