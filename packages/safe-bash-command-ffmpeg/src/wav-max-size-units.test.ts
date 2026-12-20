import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/wav-max-size-units.json" with { type: "json" };

const input = Buffer.from(fixture.inputHex, "hex");
const args = (maxSize: string) => ["-v", "error", "-f", "wav", "-max_size", maxSize,
  "-i", "/in", "-c:a", "copy", "-frames:a", "1", "-f", "wav", "/out"];

for (const { maxSize, pcmBytes } of [...fixture.cases, { maxSize: "1024", pcmBytes: 1024 }]) {
  it(`WAV max_size ${maxSize} copies ${pcmBytes} recorded PCM bytes`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: input.length, maxOutputBytes: 8192, maxCpuMs: 1000
    } }), {
      command: "ffmpeg", args: args(maxSize), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    const offset = output.indexOf("data");
    assert.ok(offset >= 0);
    assert.equal(output.readUInt32LE(offset + 4), pcmBytes);
    assert.deepEqual(output.subarray(offset + 8), input.subarray(44, 44 + pcmBytes));
  });
}

it("sync WAV max_size accepts a binary suffix", () => {
  let output: Uint8Array | undefined;
  assert.equal(evalSyncFfmpeg(args("1Ki"), undefined, path => path === "/in" ? input : undefined,
    (_path, bytes) => { output = bytes; return true; }), "");
  assert.ok(output);
  const wav = Buffer.from(output);
  assert.deepEqual(wav.subarray(wav.indexOf("data") + 8), input.subarray(44, 44 + 1024));
});

for (const maxSize of ["invalid", "1KBogus", "1i", "", "-1K", "0.0001K", "2Gi"]) {
  it(`WAV max_size rejects ${JSON.stringify(maxSize)} before writing`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: args(maxSize), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("-max_size"), stderr);
    assert.equal(volume.existsSync("/out"), false);
  });
}

it("WAV max_size suffix preserves cancellation", async () => {
  const volume = Volume.fromJSON({ "/in": input });
  const reason = new Error("cancel WAV copy");
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: args("1Ki"), cwd: "/", env: {}, signal: AbortSignal.abort(reason),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), error => error === reason);
  assert.equal(volume.existsSync("/out"), false);
});

for (const [limitName, limits] of [
  ["maxMemoryBytes", { maxMemoryBytes: 1 }], ["maxCpuMs", { maxCpuMs: -1 }]
] as const) {
  it(`WAV max_size suffix preserves ${limitName} errors`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    await assert.rejects(executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args: args("1K"), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, volume), { limitName });
    assert.equal(volume.existsSync("/out"), false);
  });
}
