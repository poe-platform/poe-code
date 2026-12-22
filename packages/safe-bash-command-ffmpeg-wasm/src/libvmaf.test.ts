import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import cases from "./fixtures/libvmaf.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 / libvmaf 3.0.0 metrics, including temporal features.
for (const fixture of cases) {
  test(`libvmaf preserves pixels and scores every selected frame: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.files.in, "base64")));
    const log = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/result"))) as {
      frames: { frameNum: number; metrics: Record<string, number> }[];
    };
    assert.deepEqual(log.frames.map(frame => frame.frameNum), fixture.frames.map(frame => frame.frameNum));
    for (const [index, expected] of fixture.frames.entries()) {
      for (const [metric, score] of Object.entries(expected.metrics)) {
        assert.ok(Math.abs(log.frames[index]!.metrics[metric]! - score) < 0.0001,
          `frame ${expected.frameNum} ${metric}: ${log.frames[index]!.metrics[metric]} != ${score}`);
      }
    }
    for (const [name, bytes] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOperations: 5 }]) {
  test(`libvmaf bounds processing and JSON output: ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      // Keep video on stdout so maxFileBytes exercises the JSON log itself.
      command: "ffmpeg", args: fixture.args.map(arg => arg === "/out" ? "pipe:1" : arg),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);
    if ("maxFileBytes" in limits) assert.ok((await readFuseFile(fs, "/result")).length <= limits.maxFileBytes!);
  });
}

for (const admission of ["memory", "cpu"]) {
  test(`libvmaf admits ${admission} before allocating worker buffers`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error(`libvmaf ${admission} refused`);
    let allocations = 0;
    t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
      construct(target, args) { allocations++; return Reflect.construct(target, args); }
    }));
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("output after admission rejection"); } },
      stderr: { async write() {} },
      checkBudget() { if (admission === "cpu") throw reason; },
      memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
    })), error => error === reason);
    assert.equal(allocations, 0);
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`libvmaf stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    const controller = new AbortController();
    const reason = new Error(`stop libvmaf: ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args.flatMap(arg => arg === "-i" ? ["-stream_loop", "-1", arg] : [arg])
        .map(arg => arg === "/out" ? "pipe:1" : arg),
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
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
