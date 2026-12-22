import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2, recorded twice: relative source x offsets are [0, 2, 6, 8, 8, 6];
// the absolute control uses [0, 2, 4, 2, 0, -2]. Compare every output pixel.
const fixture: {
  inputHex: string;
  files: Record<string, string>;
  cases: { name: string; args: string[]; outputHex: string }[];
} = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vidstabtransform-relative.json.gz", import.meta.url))).toString());
const input = Buffer.from(fixture.inputHex, "hex");

for (const recording of fixture.cases) {
  test(`bundled vidstabtransform matches native ${recording.name} translations`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const [path, contents] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(recording.outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    for (const [path, contents] of Object.entries(fixture.files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), contents);
    }
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxInputBytes: input.length }, { maxFileBytes: input.length - 1 }]) {
  test(`bundled relative translations enforce ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const [path, contents] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.cases[1]!.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("limit exceeded"), stderr);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled relative translations stop active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const [path, contents] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    const controller = new AbortController(), reason = new Error(`stop relative translations: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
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

test("bundled relative translations reserve memory before allocation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  for (const [path, contents] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, path, new TextEncoder().encode(contents));
  }
  const reason = new Error("relative translation memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[1]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});
