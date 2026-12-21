import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output, mono PCM16 at 8 kHz.
for (const [header, repetitions] of [
  ["524946462404000057415645666d74201000000001000100401f0000803e0000020010006461746100040000", 256],
  ["524946462410000057415645666d74201000000001000100401f0000803e0000020010006461746100100000", 1024],
  ["524946462420000057415645666d74201000000001000100401f0000803e0000020010006461746100200000", 2048]
] as const) {
  test(`bundled amovie reads ${repetitions * 4} PCM bytes without -i`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const pcm = Buffer.from("e80318fc".repeat(repetitions), "hex");
    const wav = Buffer.concat([Buffer.from(header, "hex"), pcm]);
    await writeFuseFile(fs, "/tone.wav", wav);
    let stderr = "";
    let reserved = 0, reservations = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-filter_complex", "amovie=/tone.wav[a]", "-map", "[a]", "-bitexact", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), pcm);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/tone.wav")), wav);
    assert.ok(reservations > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOperations: 1 }]) {
  test(`bundled amovie preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/tone.wav", Buffer.from(
      "524946462404000057415645666d74201000000001000100401f0000803e0000020010006461746100040000" + "e80318fc".repeat(256), "hex"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-filter_complex", "amovie=/tone.wav[a]", "-map", "[a]", "-bitexact", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("limit exceeded"), stderr);
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled amovie stops on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/tone.wav", Buffer.from(
      "524946462404000057415645666d74201000000001000100401f0000803e0000020010006461746100040000" + "e80318fc".repeat(256), "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop amovie: ${stop}`);
    let writes = 0, reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-filter_complex", "amovie=/tone.wav:loop=0[a]", "-map", "[a]", "-bitexact", "-f", "s16le", "pipe:1"],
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

test("bundled amovie reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("amovie memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-filter_complex", "amovie=/tone.wav[a]", "-map", "[a]", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});
