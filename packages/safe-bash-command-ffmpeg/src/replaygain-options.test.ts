import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 results on 1025 stereo f64le frames at 48 kHz.
// track_gain and track_peak are exported measurements, not writable options.
for (const [option, exitCode, reason] of [
  ["track_gain", 234, "Invalid argument"],
  ["track_peak", 234, "Invalid argument"],
  ["unknown", 8, "Option not found"]
] as const) {
  it(`rejects replaygain=${option}=1 with status ${exitCode} and no audio`, async () => {
    for (const output of ["/out", "pipe:1"]) {
      const { result, stderr, stdout, fs } = await run(`replaygain=${option}=1`, output);
      assert.equal(result.exitCode, exitCode, stderr);
      assert.ok(stderr.includes(`Error applying option '${option}' to filter 'replaygain': ${reason}`), stderr);
      assert.equal(stdout.length, 0);
      assert.equal(fs.readFileSync("/out", "utf8"), "keep");
    }
  });
}

for (const filter of ["replaygain", "replaygain="]) {
  it(`${filter} preserves every PCM16 sample`, async () => {
    const { result, stderr, stdout } = await run(filter, "pipe:1");
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.alloc(1025 * 4);
    for (let frame = 0; frame < 1025; frame++) {
      expected.writeInt16LE((frame % 7 - 3) * 2048, frame * 4);
      expected.writeInt16LE((frame % 11 - 5) * 1024, frame * 4 + 2);
    }
    assert.deepEqual(stdout, expected);
  });
}

async function run(filter: string, output: string) {
  const input = Buffer.alloc(1025 * 16);
  for (let frame = 0; frame < 1025; frame++) {
    input.writeDoubleLE((frame % 7 - 3) / 16, frame * 16);
    input.writeDoubleLE((frame % 11 - 5) / 32, frame * 16 + 8);
  }
  const fs = Volume.fromJSON({ "/out": "keep" });
  fs.writeFileSync("/in", input);
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "f64le", "-ar", "48000", "-ac", "2", "-i", "/in",
      "-af", filter, "-f", "s16le", output],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, fs);
  return { result, stderr, stdout: Buffer.concat(chunks), fs };
}
