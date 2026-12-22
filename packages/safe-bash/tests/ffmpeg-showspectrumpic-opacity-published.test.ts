import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded twice with single-thread FFmpeg 7.0.2, stereo PCM16 at 8 kHz.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-showspectrumpic-opacity.json.gz", import.meta.url
))).toString()) as { inputHex: string; examples: { args: string[]; hex: string }[] };

test("bundled spectrum opacity preserves native YUV and scales alpha before clipping", async t => {
  const outputs: Buffer[] = [];
  const input = Buffer.from(fixture.inputHex, "hex");
  for (const example of fixture.examples) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: example.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
    assert.equal(output.length, 4096);
    assert.deepEqual(output, Buffer.from(example.hex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "consults the caller budget while processing");
    assert.ok(peak >= 512 * 1024 * 1024, "accounts for the worker heap containing planes and transform scratch");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.push(output);
  }
  assert.deepEqual(outputs[0]!.subarray(0, 3072), outputs[1]!.subarray(0, 3072));
  const alpha = outputs.map(output => output.subarray(3072));
  assert.equal(alpha[0]!.filter((value, index) => value > alpha[1]![index]!).length, 1024);
  assert.deepEqual(alpha.map(plane => Math.max(...plane)), [255, 94]);
});

test("bundled spectrum reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  const reason = new Error("spectrum memory refused");
  let allocations = 0, reservations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.examples[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory refusal"); } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); reservations++; throw reason; } }
  })), error => error === reason);
  assert.equal(reservations, 1);
  assert.equal(allocations, 0);
});

for (const stop of ["cpu", "cancel"]) {
  test(`bundled spectrum honors ${stop} during processing and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop spectrum: ${stop}`);
    let reserved = 0, activeChecks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.examples[0]!.args],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      checkBudget() {
        if (reserved > 0 && ++activeChecks === 5) {
          if (stop === "cancel") controller.abort(reason);
          else throw reason;
        }
      },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(activeChecks >= 5);
    assert.equal(reserved, 0);
  });
}
