import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/palettegen-gray.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 output: one 16x16 palette after all input frames reach EOF.
for (const fixture of fixtures) {
  test(`gray palettegen matches every native byte at EOF: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(input.length, fixture.width * fixture.height * fixture.frames);
    assert.equal(output.length, 16 * 16);
    assert.equal(output.toString("hex"), fixture.output);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }]) {
  test(`gray palettegen preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[3]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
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

test("gray palettegen admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("gray palettegen memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixtures[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["eof", "cancel", "budget"]) {
  test(`gray palettegen handles streamed input through ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[3]!;
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const controller = new AbortController();
    const reason = new Error(`stop gray palettegen: ${stop}`);
    let reserved = 0;
    let chunks = 0;
    let ended = false;
    let stderr = "";
    const output: Uint8Array[] = [];
    const execution = Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args.map(arg => arg === "/in" ? "pipe:0" : arg === "/out" ? "pipe:1" : arg),
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {
        for (let offset = 0; offset < input.length; offset += fixture.width * fixture.height) {
          chunks++;
          if (stop === "cancel" && chunks === fixture.frames) controller.abort(reason);
          yield input.subarray(offset, offset + fixture.width * fixture.height);
        }
        ended = true;
      })(),
      stdout: { async write(bytes) {
        assert.equal(ended, true, "palette must wait for EOF");
        assert.ok(reserved > 0);
        output.push(bytes.slice());
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { if (stop === "budget" && chunks === fixture.frames) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }));
    if (stop === "eof") {
      assert.equal((await execution).exitCode, 0, stderr);
      assert.equal(Buffer.concat(output).toString("hex"), fixture.output);
    } else {
      await assert.rejects(execution, error => error === reason);
      assert.equal(ended, false);
      assert.equal(output.length, 0);
    }
    assert.equal(chunks, fixture.frames);
    assert.equal(reserved, 0);
  });
}
