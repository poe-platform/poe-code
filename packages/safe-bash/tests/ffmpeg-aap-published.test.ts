import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const inputSample = (i: number) => [(i % 7 - 3) / 16, (i % 11 - 5) / 32];
const desiredSample = (i: number) => [inputSample(i)[0]! / 2 + (i % 3 - 1) / 64,
  inputSample(i)[1]! / 2 + (i % 5 - 2) / 128];

function inputs(frames: number, zeroDesired = false) {
  const input = Buffer.alloc(frames * 16);
  const desired = Buffer.alloc(frames * 16);
  for (let i = 0; i < frames; i++) for (let ch = 0; ch < 2; ch++) {
    input.writeDoubleLE(inputSample(i)[ch]!, i * 16 + ch * 8);
    desired.writeDoubleLE(zeroDesired ? 0 : desiredSample(i)[ch]!, i * 16 + ch * 8);
  }
  return { input, desired };
}

const args = (options: string) => ["-v", "error", ...["/in", "/desired"].flatMap(path =>
  ["-f", "f64le", "-ar", "8000", "-ac", "2", "-i", path]),
"-filter_complex", `[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];[a][b]aap=${options}[out]`,
"-map", "[out]", "-f", "s16le", "/out"];

// These independent routing models also match recorded FFmpeg 7.0.2 PCM16 output.
for (const [frames, mode] of [[65, "i"], [257, "d"], [1025, "o"]] as const) {
  test(`bundled aap preserves the stereo ${frames}-frame ${mode} invariant through EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const { input, desired } = inputs(frames, mode === "o");
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/desired", desired);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: args(`order=4:projection=2:precision=double:out_mode=${mode}`),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) for (let ch = 0; ch < 2; ch++) {
      expected.writeInt16LE(mode === "o" ? 0 : (mode === "i" ? inputSample : desiredSample)(i)[ch]! * 32768,
        i * 4 + ch * 2);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/desired")), desired);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("bundled aap learns a nonzero desired signal across frames and channels", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const { input, desired } = inputs(65);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/desired", desired);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: args("order=4:projection=2:mu=0.125:delta=0.125:precision=double:out_mode=e"),
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, 65 * 4);
  // A closed-form 2×2 inverse gives an independent affine-projection model.
  // The regularizer keeps this small signal's Gram matrix diagonally dominant.
  for (let ch = 0; ch < 2; ch++) {
    const coefficients = [0, 0, 0, 0];
    let previousError = 0;
    const sample = (i: number) => i < 0 ? 0 : inputSample(i)[ch]!;
    for (let i = 0; i < 65; i++) {
      const current = coefficients.map((_, k) => sample(i - k));
      const previous = coefficients.map((_, k) => sample(i - k - 1));
      const estimate = coefficients.reduce((sum, coefficient, k) => sum + coefficient * current[k]!, 0);
      assert.ok(Math.abs(output.readInt16LE(i * 4 + ch * 2) - estimate * 32768) <= 0.5,
        `channel ${ch}, sample ${i}`);
      const error = desiredSample(i)[ch]! - estimate;
      const aa = 0.125 + current.reduce((sum, x) => sum + x * x, 0);
      const bb = 0.125 + previous.reduce((sum, x) => sum + x * x, 0);
      const ab = current.reduce((sum, x, k) => sum + x * previous[k]!, 0);
      const determinant = aa * bb - ab * ab;
      const w0 = (bb * error - ab * previousError) / determinant;
      const w1 = (aa * previousError - ab * error) / determinant;
      for (let k = 0; k < 4; k++) coefficients[k]! += 0.125 * (current[k]! * w0 + previous[k]! * w1);
      previousError = error;
    }
    assert.ok(coefficients[0]! > 0.1, `channel ${ch} learned a nonzero gain`);
  }
});

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOperations: 1 }]) {
  test(`bundled aap enforces ${Object.keys(limits)[0]} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const { input, desired } = inputs(65);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/desired", desired);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: args("order=4:projection=2:precision=double"),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);
  });
}

test("bundled aap reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("aap memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, values) { allocations++; return Reflect.construct(target, values); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: args("order=4:projection=2"), fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled aap stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const { input, desired } = inputs(65);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/desired", desired);
    const controller = new AbortController();
    const reason = new Error(`stop aap: ${stop}`);
    let reserved = 0;
    let writes = 0;
    const streaming = args("order=4:projection=2:precision=double").slice(0, -1)
      .flatMap(arg => arg === "-i" ? ["-stream_loop", "-1", arg] : [arg]);
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...streaming, "pipe:1"], fs, cwd: "/", env: {},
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
