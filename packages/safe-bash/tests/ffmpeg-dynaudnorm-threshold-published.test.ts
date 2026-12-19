import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 output: stereo PCM16 at 8 kHz with quiet/loud regions,
// independent oscillations, DC offsets and a partial final normalization frame.
const input = Buffer.alloc(2049 * 4);
for (let i = 0; i < 2049; i++) {
  const amplitude = [1500, 16000, 4000, 24000][Math.floor(i / 513)]!;
  input.writeInt16LE(Math.round(Math.sin(i * 0.21) * amplitude + 400), i * 4);
  input.writeInt16LE(Math.round(Math.sin(i * 0.37) * amplitude * 0.3 - 200), i * 4 + 2);
}

async function run(option: string, graph = false) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    const filter = `dynaudnorm=framelen=10:gausssize=3${option}`;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { result, stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

test("bundled dynaudnorm threshold and t match reference normalization", async () => {
  const normalized = await run(":threshold=0.1");
  assert.equal(normalized.result.exitCode, 0, normalized.stderr);
  assert.equal(normalized.bytes.length, input.length);
  assert.equal(createHash("sha256").update(normalized.bytes).digest("hex"),
    "993f099efd929bc0bc293a0edb453bfc56a308f338620af48ed7e4fcb74d6b22");
  const alias = await run(":t=0.1", true);
  assert.equal(alias.result.exitCode, 0, alias.stderr);
  assert.deepEqual(alias.bytes, normalized.bytes);
  // Quiet opening audio stays unchanged; louder audio still receives gain.
  assert.deepEqual(normalized.bytes.subarray(0, 320), input.subarray(0, 320));
  assert.notDeepEqual(normalized.bytes.subarray(513 * 4), input.subarray(513 * 4));
});

test("bundled dynaudnorm preserves the default threshold and accepts its boundaries", async () => {
  const baseline = await run("");
  assert.equal(baseline.result.exitCode, 0, baseline.stderr);
  const disabled = await run(":threshold=0");
  assert.equal(disabled.result.exitCode, 0, disabled.stderr);
  assert.deepEqual(disabled.bytes, baseline.bytes);
  assert.notDeepEqual(baseline.bytes.subarray(0, 320), input.subarray(0, 320));
  const maximum = await run(":t=1");
  assert.equal(maximum.result.exitCode, 0, maximum.stderr);
  assert.equal(maximum.bytes.length, input.length);
  assert.deepEqual(maximum.bytes.subarray(0, 513 * 4), input.subarray(0, 513 * 4));
});

test("bundled dynaudnorm rejects out-of-range thresholds without replacing output", async () => {
  for (const option of [":threshold=-0.1", ":t=1.1"]) {
    const { result, stderr, bytes } = await run(option);
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes("dynaudnorm"), stderr);
    assert.equal(bytes.toString(), "KEEP");
  }
});
