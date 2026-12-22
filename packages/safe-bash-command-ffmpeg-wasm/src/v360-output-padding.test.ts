import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import recordings from "./fixtures/v360-output-padding.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2: three gray frames, six square faces and a three-pixel input
// inset. Fractional padding includes exact corner ties between adjacent faces.
for (const recording of recordings) {
  for (const fixture of recording.cases) {
    test(`v360 ${recording.size}-pixel faces match native ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(recording.input, "base64"));
      const expected = inflateSync(Buffer.from(fixture.output, "base64"));
      await writeFuseFile(fs, "/in", input);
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
      assert.equal(output.length, recording.size ** 2 * 6 * 3);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}

test("v360 padding admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const recording = recordings[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(recording.input, "base64")));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("v360 memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...recording.cases[2]!.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

for (const stop of ["cancel", "budget"]) {
  test(`v360 padding stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const recording = recordings[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(recording.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop v360: ${stop}`);
    let reserved = 0, writes = 0, checks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...recording.cases[2]!.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { checks++; if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
