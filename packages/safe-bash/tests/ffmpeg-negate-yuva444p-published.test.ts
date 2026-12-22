import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-negate-yuva444p.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 bytes: three frames at 16x12 and 24x16 with independent alpha.
for (const fixture of fixtures) {
  test(`bundled negate preserves unselected YUVA444P planes: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    await writeFuseFile(fs, "/in", input);
    let reserved = 0, peak = 0, checks = 0;
    const command = createFfmpegCommand({ limits: {
      memoryBytes: 64 * 1024 * 1024, timeoutMs: 10000,
      maxInputBytes: input.length, maxOutputBytes: expected.length, maxFileBytes: expected.length
    } });
    for (const control of [false, true]) {
      const args = ["-y", ...fixture.args];
      if (control) args[args.indexOf("-vf") + 1] = "null";
      let stderr = "";
      const result = await command.execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(15000), stdin: (async function* () {})(),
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
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), control ? input : expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    }
    assert.ok(peak >= 64 * 1024 * 1024);
    assert.ok(checks > 2);
  });
}

test("bundled negate admits working memory before allocating transport", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  const reason = new Error("negate memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(15000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled negate stops on ${stop} and releases working memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop negate: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand({ limits: {
      memoryBytes: 64 * 1024 * 1024
    } }).execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
