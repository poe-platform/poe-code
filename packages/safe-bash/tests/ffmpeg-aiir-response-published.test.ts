import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 WASM frames, independently checked against af_aiir.c's raster equations.
// Exercise the published WASM command selected by Safe Bash, including both output pads.
const { examples }: { examples: { case: { name: string; inputHex: string;
  files: Record<string, string>; args: string[] }; reference: { hex: string; exitCode: number } }[] } =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-aiir-response.json.gz", import.meta.url))).toString());

for (const { case: recording, reference } of examples) test(`bundled ${recording.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
  for (const [path, hex] of Object.entries(recording.files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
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
  assert.equal(result.exitCode, reference.exitCode, stderr);
  const actual = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(actual.length, reference.hex.length / 2);
  assert.equal(Buffer.compare(actual, Buffer.from(reference.hex, "hex")), 0, "recorded RGBA frame bytes");
  assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), recording.inputHex);
  assert.ok(peak > 0);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOutputBytes: 100 }, { maxOperations: 1 }]) {
  test(`bundled aiir response preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const recording = examples[0]!.case;
    await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
    let stderr = "", reserved = 0, outputBytes = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: limits.maxOutputBytes
        ? [...recording.args.slice(0, -1), "pipe:1"] : recording.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes) { outputBytes += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("limit exceeded"), stderr);
    assert.equal(outputBytes, 0);
    assert.equal(reserved, 0);
  });
}

test("bundled aiir response reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const recording = examples[0]!.case;
  await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
  const existing = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/out", existing);
  const reason = new Error("response memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.deepEqual(await readFuseFile(fs, "/out"), existing);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled aiir response stops rendering on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const recording = examples[0]!.case;
    await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop response: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...recording.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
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
