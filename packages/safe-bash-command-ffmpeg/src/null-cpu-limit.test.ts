import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

// Recorded PCM WAV: mono, 8000 Hz, 4224 signed 16-bit samples.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 8448 }, (_, i) => i % 256))
]);

for (const [stage, elapsed] of [["read", 0], ["read", 1], ["read", 2], ["parse", 2]] as const) {
  it(`checks WAV-to-null CPU time after ${stage} at ${elapsed} ms`, async t => {
    const volume = Volume.fromJSON({ "/in": input });
    let stdout = "", stderr = "", now = 10000;
    const metrics: { elapsedMs: number }[] = [];
    const asts = allMediaAsts();
    const wav = asts.find(ast => ast.id === "wav")!;
    const parse = wav.parse;
    t.mock.method(wav, "parse", (...args: Parameters<typeof parse>) => {
      const document = parse(...args);
      if (stage === "parse") now = 10000 + elapsed;
      return document;
    });
    // Advance the clock after the command has read the input.
    t.mock.method(Date, "now", () => now);
    const result = await executeWithVolume(createFfmpegCommand({
      asts, limits: { maxCpuMs: 1 }, onMetrics: stats => { metrics.push(stats); }
    }), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-v", "error", "-y", "-i", "/in", "-map", "0:a", "-c:a", "libopus", "-f", "null", "/out"],
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume, fs => observeFiles(fs, { read: (_path, bytes) => {
      if (stage === "read") now = 10000 + elapsed;
      return bytes;
    } }));
    assert.equal(result.exitCode, elapsed > 1 ? 1 : 0, stderr);
    if (elapsed > 1) {
      assert.ok(stderr.includes("maxCpuMs"), stderr);
      assert.deepEqual(metrics, []);
    } else {
      assert.equal(stderr, "");
      assert.equal(metrics.length, 1);
      assert.equal(metrics[0]!.elapsedMs, elapsed);
    }
    assert.equal(stdout, "");
    assert.deepEqual(volume.readdirSync("/"), ["in"]);
  });
}
