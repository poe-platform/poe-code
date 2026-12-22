import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import phases from "./fixtures/sinc-phase.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 PCM16 across minimum, intermediate, linear and maximum phase.
for (const { source, hex } of phases) {
  test(`sinc matches recorded phase coefficients: ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", source, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 128);
    assert.deepEqual(output, Buffer.from(hex, "hex"));
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

test("sinc preserves phase coefficients across packet boundaries and duration clipping", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const chunks: Buffer[] = [];
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", phases[0]!.source + ":n=7",
      "-t", "0.004", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(phases[0]!.hex, "hex").subarray(0, 64));
});

test("sinc reserves runtime memory before allocating the worker", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("sinc memory exhausted");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", phases[0]!.source, "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

test("sinc propagates CPU budget exhaustion and releases runtime memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("sinc CPU exhausted");
  let outputRequested = false, reserved = 0;
  await writeFuseFile(fs, "/out", new Uint8Array());
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", phases[0]!.source, "-f", "s16le", "/out"],
    fs: { ...fs, async lookup(...args: Parameters<typeof fs.lookup>) {
      if (new TextDecoder().decode(args[1]) === "out") outputRequested = true;
      return fs.lookup(...args);
    } },
    cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    checkBudget() { if (outputRequested) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  }), error => error === reason);
  assert.equal(outputRequested, true);
  assert.equal((await readFuseFile(fs, "/out")).length, 0);
  assert.equal(reserved, 0);
});
