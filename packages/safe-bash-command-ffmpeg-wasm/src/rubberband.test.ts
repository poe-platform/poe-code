import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded native FFmpeg 7.0.2 control: stereo PCM16 silence at 44100 Hz.
for (const length of [1025, 4097, 8193]) it(`rubberband preserves ${length} silent frames`, async () => {
  const input = Buffer.alloc(length * 4);
  const { result, stderr, output } = await run(input, "asetnsamples=n=32:p=0,rubberband=tempo=1:pitch=1");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
});

for (const [tempo, pitch] of [[2, 1], [1, 2], [0.5, 0.75]] as const) {
  it(`rubberband independently changes tempo=${tempo} and pitch=${pitch} in an audio graph`, async () => {
    const rate = 8000, length = rate;
    const input = Buffer.alloc(length * 4);
    for (let i = 0; i < length; i++) input.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * 400 * i / rate)), i * 4);
    const { result, stderr, output } = await run(input, `rubberband@stretch=tempo=${tempo}:pitch=${pitch}`, rate, true);
    assert.equal(result.exitCode, 0, stderr);
    const samples = output.length / 4;
    assert.ok(Math.abs(samples - length / tempo) < 1024, `output length ${samples}`);
    // Count positive-going crossings away from the start/end transients.
    let crossings = 0, energy = 0;
    const start = Math.floor(samples / 4), end = Math.floor(samples * 3 / 4);
    for (let i = start + 1; i < end; i++) {
      const value = output.readInt16LE(i * 4);
      if (value > 0 && output.readInt16LE((i - 1) * 4) <= 0) crossings++;
      energy += value * value;
      assert.equal(output.readInt16LE(i * 4 + 2), 0, "silent channel remains independent");
    }
    assert.ok(energy / (end - start) > 1e6, "audible output");
    const frequency = crossings * rate / (end - start);
    assert.ok(Math.abs(frequency - 400 * pitch) < 15, `output frequency ${frequency}`);
  });
}

it("supports the documented Rubber Band mode switches", async () => {
  const input = Buffer.alloc(4097 * 4);
  const { result, stderr, output } = await run(input,
    "rubberband=transients=smooth:detector=soft:phase=independent:window=short:smoothing=on:formant=preserved:pitchq=quality:channels=together");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
});

it("rebuilds output timestamps from the first input timestamp", async () => {
  const { result, stderr, output } = await run(Buffer.alloc(8193 * 4),
    "asetpts=PTS+44100,rubberband=tempo=2,atrim=start=1:end=1.01");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(output.length, 441 * 4);
});

for (const option of ["tempo=0", "pitch=101", "pitch=NaN", "transients=invalid", "unknown=1", "enable=0"]) {
  it(`rejects rubberband ${option} without overwriting output`, async () => {
    const { result, output } = await run(Buffer.alloc(4097 * 4), `rubberband=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString("utf8"), "KEEP");
  });
}

async function run(input: Buffer, filter: string, rate = 44100, graph = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", String(rate), "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(reserved, 0);
    return { result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

for (const stop of ["cancel", "budget"]) it(`rubberband stops active stretching on ${stop} and releases memory`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(8193 * 4));
  const controller = new AbortController();
  const reason = new Error(`stop rubberband: ${stop}`);
  let writes = 0, reserved = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
      "-af", "rubberband=tempo=0.5:pitch=2", "-f", "s16le", "pipe:1"],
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
