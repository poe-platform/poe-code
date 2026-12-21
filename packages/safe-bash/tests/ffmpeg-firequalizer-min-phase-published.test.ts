import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const recordings: { case: { name: string; samples: number; inputHex: string; args: string[] }; reference: { expectedHex: string } }[] =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-firequalizer-min-phase.json.gz", import.meta.url))).toString());

// FFmpeg 7.0.2, stereo f32le at 8 kHz. Different floating FFT butterfly
// orders may differ by 2e-6 absolute amplitude; frame counts must match exactly.
for (const { case: input, reference } of recordings) test(`bundled ${input.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  let stderr = "";
  let reserved = 0, peak = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; peak = Math.max(peak, reserved); return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const actual = Buffer.from(await readFuseFile(fs, "/out"));
  const expected = Buffer.from(reference.expectedHex, "hex");
  assert.equal(actual.length, (input.samples + 160) * 8);
  assert.equal(actual.length, expected.length);
  for (let offset = 0; offset < expected.length; offset += 4) {
    assert.ok(Math.abs(actual.readFloatLE(offset) - expected.readFloatLE(offset)) <= 2e-6,
      `frame ${Math.floor(offset / 8)}, channel ${offset / 4 % 2}: ${actual.readFloatLE(offset)} != ${expected.readFloatLE(offset)}`);
  }
  assert.ok(peak > 0);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});

for (const stop of ["cancel", "budget"]) test(`bundled minimum-phase firequalizer stops active processing on ${stop} and releases memory`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(1025 * 4));
  const controller = new AbortController();
  const reason = new Error(`stop minimum-phase firequalizer: ${stop}`);
  let reserved = 0;
  let writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
      "-af", "asetnsamples=n=32:p=0,firequalizer=gain='if(lt(f,1200),-12,0)':delay=0.01:min_phase=1", "-f", "s16le", "pipe:1"],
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
