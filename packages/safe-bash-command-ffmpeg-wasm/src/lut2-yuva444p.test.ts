import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/lut2-yuva444p.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 bytes for three matched frames, including independent alpha.
for (const fixture of fixtures) {
  for (const control of [false, true]) {
    test(`${control ? "null control" : "lut2"} preserves every YUVA byte: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const inputs = fixture.inputs.map(input => inflateSync(Buffer.from(input, "base64")));
      for (const [index, input] of inputs.entries()) await writeFuseFile(fs, `/${index}`, input);
      const args = [...fixture.args];
      if (control) args[args.indexOf("-filter_complex") + 1] = "[0:v]null[v]";
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = control ? inputs[0]! : inflateSync(Buffer.from(fixture.expected, "base64"));
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing recorded byte");
      for (const [index, input] of inputs.entries()) assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${index}`)), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}

test("lut2 admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  for (const [index, input] of fixture.inputs.entries()) {
    await writeFuseFile(fs, `/${index}`, inflateSync(Buffer.from(input, "base64")));
  }
  const reason = new Error("lut2 memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`lut2 stops processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [index, input] of fixture.inputs.entries()) {
      await writeFuseFile(fs, `/${index}`, inflateSync(Buffer.from(input, "base64")));
    }
    const controller = new AbortController();
    const reason = new Error(`stop lut2: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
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
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
