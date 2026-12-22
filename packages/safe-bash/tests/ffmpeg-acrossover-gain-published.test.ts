import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: 8 kHz PCM16, 32-sample packets, independent low/high gains.
const recordings: {
  case: { name: string; frames: number; inputHex: string; files: Record<string, string>; args: string[] };
  reference: { hex: string };
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-acrossover-gain.json.gz", import.meta.url))).toString());

for (const { case: input, reference } of recordings) {
  test(`bundled ${input.name} matches independent low/high output gains`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
    for (const [path, hex] of Object.entries(input.files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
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
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(actual.length, input.frames * 4);
    assert.equal(actual.toString("hex"), reference.hex);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), input.inputHex);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

for (const exact of [false, true]) {
  test(`bundled acrossover bounds both output bands at ${exact ? "exactly" : "one byte below"} their PCM size`, async t => {
    const { case: input, reference } = recordings[0]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits: { maxFileBytes: reference.hex.length / 2 - (exact ? 0 : 1) } }).execute({
      command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    if (exact) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), reference.hex);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("file write limit exceeded"), stderr);
    }
    assert.equal(reserved, 0);
  });
}

test("bundled acrossover reserves memory before allocating working buffers", async t => {
  const { case: input } = recordings[0]!;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  const reason = new Error("crossover memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled acrossover releases memory and preserves active ${stop}`, async t => {
    const { case: input } = recordings[0]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop crossover: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...input.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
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
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}
