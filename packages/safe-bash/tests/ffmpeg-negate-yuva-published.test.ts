import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-negate-yuva.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: three YUVA444P frames at each size and alpha setting.
for (const fixture of fixtures) {
  const control = [...fixture.cases[0]!.args];
  control[control.indexOf("-vf") + 1] = "null";
  for (const { args, expected: recording } of [...fixture.cases, { args: control, expected: fixture.input }]) {
    test(`bundled ${args[args.indexOf("-vf") + 1]} matches native YUVA444P ${fixture.size}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(fixture.input, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = inflateSync(Buffer.from(recording, "base64"));
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing recorded YUVA byte");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded runtime heap and frame storage");
      assert.ok(checks > 1, "checks the execution budget during processing");
      assert.equal(reserved, 0, "releases runtime memory");
    });
  }
}

for (const stop of ["memory", "cancel", "budget"]) {
  test(`bundled negate respects ${stop} and releases admitted memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const args = [...fixture.cases[1]!.args.slice(0, -1), "pipe:1"];
    const controller = new AbortController();
    const reason = new Error(`stop negate: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes >= 512 * 1024 * 1024);
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0, "rejects memory admission before allocating worker buffers");
    assert.equal(reserved, 0);
  });
}
