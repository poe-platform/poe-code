import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import gains from "./fixtures/ffmpeg-aiir-gains.json" with { type: "json" };

// Exact FFmpeg 7.0.2 PCM16 output, also matched by the independent recurrence
// y[n] = .5*x[n] + .25*x[n-1] + .5*y[n-1], from zero state per channel.
for (const [frames, expected] of [
  [65, "bd3bf84e0031771a7dae0f23bc85bd7fc803964743af127869fd32b4c5fed946"],
  [257, "4f3088f5774162e2a43e8de5413853c72838b6c4c9f315611e9947b13310db59"],
  [1025, "cda6265319996ab202c957f921208dc6d5a292abf448327cb47946a258478425"]
] as const) {
  test(`bundled aiir keeps feedback across ${frames} stereo samples in 32-sample frames`, async t => {
    const input = Buffer.alloc(frames * 16);
    for (let i = 0; i < frames; i++) {
      input.writeDoubleLE((i % 7 - 3) / 16, i * 16);
      input.writeDoubleLE((i % 11 - 5) / 32, i * 16 + 8);
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", "asetnsamples=n=32:p=0,aiir=zeros='0.5 0.25':poles='1 -0.5':format=tf:process=d:precision=dbl:normalize=0:gains='1|1'",
        "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, frames * 4);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
    assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled aiir applies distinct higher-order coefficients and gains in an audio graph", async t => {
  const input = Buffer.alloc(65 * 16);
  input.writeDoubleLE(0.125, 0);
  input.writeDoubleLE(0.125, 8);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]asetnsamples=n=8:p=0,aiir@custom=z='0.5 0.25 -0.125 0.0625|0 1':p='1 -0.5|1':k='1|0.5':f=tf:r=d:n=0[out]",
      "-map", "[out]", "-f", "f64le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, input.length);
  let previous = 0;
  for (let i = 0; i < 65; i++) {
    const left = 0.125 * ([0.5, 0.25, -0.125, 0.0625][i] ?? 0) + 0.5 * previous;
    assert.equal(output.readDoubleLE(i * 16), left);
    // Unnormalized TF gain affects the numerator and the wet output.
    assert.equal(output.readDoubleLE(i * 16 + 8), i === 1 ? 0.03125 : 0);
    previous = left;
  }
});

test("bundled aiir preserves output when its memory reservation is denied", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const existing = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/in", new Uint8Array(65 * 16));
  await writeFuseFile(fs, "/out", existing);
  const reason = new Error("memory budget exhausted");
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-af", "aiir=z='0.5 0.25':p='1 -0.5':f=tf:r=d:n=0", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      assert.ok(bytes > 0);
      throw reason;
    } }
  }), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/out"), existing);
});

// Recorded FFmpeg 7.0.2 stereo PCM16. Channel gains apply twice in unnormalized
// TF; dry/wet scale the signal, while mix blends original and filtered samples.
for (const [option, expectedHex, firstSamples] of [
  ["gains=.5|.75", gains.gainsHex, [-688, -1549]],
  ["k=.5|.75", gains.gainsHex, [-688, -1549]],
  ["", gains.controlHex, [-2754, -2754]],
  ["dry=0.5", gains.dryHex, [-1377, -1377]],
  ["wet=0.5", gains.dryHex, [-1377, -1377]],
  ["mix=0.25", gains.mixHex, [-4820, -4820]]
] as const) {
  test(`bundled aiir matches gains and mixing for ${option || "unity control"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(gains.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", "aiir=zeros=0.5 0.25:poles=1 -0.5:format=tf:process=d:normalize=0" + (option ? `:${option}` : ""),
        "-f", "s16le", "/out"],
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
    assert.equal(output.length, 2052);
    assert.deepEqual([output.readInt16LE(0), output.readInt16LE(2)], firstSamples);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
