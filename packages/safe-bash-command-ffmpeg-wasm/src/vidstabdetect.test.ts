import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import cases from "./fixtures/vidstabdetect.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 input and rawvideo output; transform serialization may vary.
for (const fixture of cases) {
  test(`vidstabdetect preserves pixels and produces usable motion data: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let reserved = 0;
    let checks = 0;
    const command = createFfmpegCommand();
    const execute = async (args: string[]) => {
      let stderr = "";
      const result = await command.execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(reserved, 0);
      assert.ok(checks > 1);
    };
    await execute(fixture.args);
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.ok((await readFuseFile(fs, "/moves.trf")).length > 0);
    await execute(fixture.args.map(arg => arg === "vidstabdetect=result=/moves.trf"
      ? "vidstabtransform=input=/moves.trf" : arg === "/out" ? "/stabilized" : arg));
    assert.equal((await readFuseFile(fs, "/stabilized")).length, expected.length);
    for (const [name, bytes] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
    }
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOperations: 5 }]) {
  test(`vidstabdetect preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[2]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.files.in, "base64")));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
  });
}

test("vidstabdetect admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.files.in, "base64")));
  const reason = new Error("vidstabdetect memory refused");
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
  test(`vidstabdetect stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.files.in, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop vidstabdetect: ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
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
