import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 7.0.2 recording: mono PCM16 WAV, 4224 samples at 8 kHz.
const pcm = Buffer.alloc(4224 * 2);
for (let i = 0; i < 4224; i++) pcm.writeInt16LE(2 * (i - 2112), i * 2);
const wav = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  pcm
]);

for (const [limit, expectedBytes, options] of [
  [1000, 1024, []], [2048, 2048, []], [0, 0, []], [1, 1024, []],
  [1025, 2048, []], [9000, pcm.length, []],
  [1000, 1024, ["-c:a", "copy"]], [1000, 1024, ["-c:a", "pcm_s16le"]],
  [1000, 1024, ["-af", "volume=0.5"]], [2048, 1024, ["-frames:a", "1"]]
] as const) {
  test(`raw s16le -fs ${limit} ${options.join(" ")} retains complete PCM packets`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", wav);
    let stderr = "";
    const result = await createFfmpegCommand({
      limits: { maxMemoryBytes: 8388608, maxOutputBytes: Math.max(1, expectedBytes), maxCpuMs: 1000 }
    }).execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-i", "/in", ...options, "-fs", String(limit), "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.from(pcm.subarray(0, expectedBytes));
    if (options[0] === "-af") {
      for (let i = 0; i < expected.length; i += 2) expected.writeInt16LE(expected.readInt16LE(i) / 2, i);
    }
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, expectedBytes);
    assert.deepEqual(output, expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), wav);
  });
}

for (const limits of [{ maxOutputBytes: 1000 }, { maxMemoryBytes: 8192 }]) {
  test(`-fs keeps the independent ${Object.keys(limits)[0]} hard cap`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", wav);
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-i", "/in", "-fs", "1000", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}

test("raw PCM size limits reset for subsequent outputs", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", wav);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-y", "-i", "/in",
      "-fs", "1000", "-f", "s16le", "/short", "-f", "s16le", "/full"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/short")), pcm.subarray(0, 1024));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/full")), pcm);
});

test("raw PCM size limits preserve cancellation before output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const reason = new Error("cancel PCM input");
  let writes = 0;
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-i", "pipe:0", "-fs", "1000", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () { yield wav; controller.abort(reason); })(),
    stdout: { async write() { writes++; } }, stderr: { async write() {} }
  }), error => error === reason);
  assert.equal(writes, 0);
});
