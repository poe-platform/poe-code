import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Unity FIR at 44.1 kHz and 1 ms delay: 89 taps, with 44 silent frames
// before and after the original PCM. FFmpeg 7 and the independent FIR model agree.
for (const length of [65, 257, 1025]) test(`bundled firequalizer preserves ${length} stereo frames and drains the FIR tail`, async t => {
  const input = Buffer.alloc(length * 4);
  for (let i = 0; i < length; i++) {
    input.writeInt16LE((i % 7 - 3) * 256, i * 4);
    input.writeInt16LE((i % 11 - 5) * 128, i * 4 + 2);
  }
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  let reserved = 0;
  let checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
      "-af", "asetnsamples=n=32:p=0,firequalizer=gain=0:delay=0.001", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat([Buffer.alloc(44 * 4), input, Buffer.alloc(44 * 4)]));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});

test("bundled firequalizer applies frequency-dependent gain in a named audio graph", async t => {
  const input = Buffer.alloc(65 * 4);
  input.writeInt16LE(8192, 0);
  input.writeInt16LE(-4096, 5 * 4 + 2);
  // Inverse transform of 1 + 0.5*cos(2*pi*f/sr): taps [0.25, 1, 0.25].
  const expected = Buffer.alloc(67 * 4);
  for (const [offset, amplitude] of [[0, 8192], [5 * 4 + 2, -4096]] as const) {
    expected.writeInt16LE(amplitude / 4, offset);
    expected.writeInt16LE(amplitude, offset + 4);
    expected.writeInt16LE(amplitude / 4, offset + 8);
  }
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]asetnsamples=n=3:p=0,firequalizer@eq=gain='1+0.5*cos(2*PI*f/sr)':scale=linlin:delay=0:wfunc=rectangular[out]",
      "-map", "[out]", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
});

for (const stop of ["cancel", "budget"]) test(`bundled firequalizer stops active processing on ${stop} and releases memory`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(1025 * 4));
  const controller = new AbortController();
  const reason = new Error(`stop firequalizer: ${stop}`);
  let reserved = 0;
  let writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
      "-af", "asetnsamples=n=32:p=0,firequalizer=gain=0:delay=0.001", "-f", "s16le", "pipe:1"],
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
  assert.ok(writes > 0);
  assert.equal(reserved, 0);
});
