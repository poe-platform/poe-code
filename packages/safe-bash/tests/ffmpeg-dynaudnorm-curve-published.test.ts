import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Changing stereo levels, independent oscillations, DC offsets and a partial
// final normalization frame exercise the published command's peak mapping.
const input = Buffer.alloc(2049 * 4);
for (let i = 0; i < 2049; i++) {
  const amplitude = [1500, 16000, 4000, 24000][Math.floor(i / 513)]!;
  input.writeInt16LE(Math.round(amplitude * Math.sin(i * 0.21) + 400), i * 4);
  input.writeInt16LE(Math.round(amplitude * 0.3 * Math.sin(i * 0.37) - 200), i * 4 + 2);
}

async function run(option: string, graph = false) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const filter = `dynaudnorm=framelen=10:gausssize=3${option}`;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    if (result.exitCode !== 0) {
      await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
      return { ...result, stderr, bytes: Buffer.alloc(0) };
    }
    return { ...result, stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally { await fs.destroy(); }
}

test("bundled dynaudnorm applies custom peak curves and the v alias", async () => {
  const baseline = await run("");
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  assert.equal(baseline.bytes.length, input.length);
  for (const [option, graph] of [[":curve=p*0.5", false], [":v=p/2", true]] as const) {
    const result = await run(option, graph);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.bytes.length, input.length);
    assert.notDeepEqual(result.bytes, baseline.bytes);
    // FFmpeg's gain is min(curve(p)/p, peak/p, rmsGain), then softly capped:
    // 10 * erf(sqrt(pi) / 2 * 0.5 / 10). The curve dominates every frame here.
    const gain = 0.49967294344087865;
    for (let offset = 0; offset < input.length; offset += 2) {
      assert.ok(Math.abs(result.bytes.readInt16LE(offset) - input.readInt16LE(offset) * gain) <= 0.5,
        `PCM sample ${offset / 2} follows the curve through the final frame`);
    }
  }
  const unconstrained = await run(":curve=1");
  assert.equal(unconstrained.exitCode, 0, unconstrained.stderr);
  assert.deepEqual(unconstrained.bytes, baseline.bytes);
});

test("bundled dynaudnorm rejects invalid curves", async () => {
  for (const option of [":curve=unknown", ":v=p*"]) {
    const result = await run(option);
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("dynaudnorm"), result.stderr);
  }
});
