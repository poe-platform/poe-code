import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg audio-only witness: 2048 stereo PCM16 frames at 8000 Hz.
const channels = [
  Float64Array.from({ length: 2048 }, (_, i) => (i < 1536 ? [8192, -4096, 0, 4096][i % 4]! : 1024) / 32768),
  Float64Array.from({ length: 2048 }, (_, i) => (i < 1536 ? -16384 : 512) / 32768)
];
const input = encodeWav({ sampleRate: 8000, channels });
const pcm = Buffer.alloc(2048 * 4);
for (let i = 0; i < 2048; i++) {
  pcm.writeInt16LE(channels[0]![i]! * 32768, i * 4);
  pcm.writeInt16LE(channels[1]![i]! * 32768, i * 4 + 2);
}

async function run(options: string) {
  const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input), "/out.pcm": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-hide_banner", "-nostats", "-y", "-v", "verbose", "-i", "/in.wav", "-af",
      `ebur128=metadata=1${options ? `:${options}` : ""},ametadata=print:file=/meta,ashowinfo`,
      "-f", "s16le", "/out.pcm"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume };
}

it("preserves PCM, ordered metadata, framing and summaries with inactive ebur128 display settings", async () => {
  const baseline = await run("");
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  assert.deepEqual(baseline.volume.readFileSync("/out.pcm"), pcm);
  const metadata = baseline.volume.readFileSync("/meta", "utf8");
  assert.ok(String(metadata).includes("lavfi.r128.M="));
  assert.equal(String(metadata).split("frame:").length - 1, 2);
  assert.ok(baseline.stderr.includes("Summary:"));
  assert.ok(baseline.stderr.includes("nb_samples:448"), baseline.stderr);
  for (const options of ["video=0", "size=320x240", "meter=18", "gauge=shortterm",
    "video=0:size=320x240:meter=18:gauge=shortterm"]) {
    const result = await run(options);
    assert.equal(result.exitCode, 0, `${options}: ${result.stderr}`);
    assert.deepEqual(result.volume.readFileSync("/out.pcm"), pcm, options);
    assert.equal(result.volume.readFileSync("/meta", "utf8"), metadata, options);
    assert.equal(result.stderr, baseline.stderr, options);
  }
});

it("validates ebur128 display values even when video is disabled, without replacing output", async () => {
  for (const options of ["video=bad", "video=2", "size=bad", "size=0x240", "size=320x-1",
    "meter=8", "meter=19", "meter=bad", "gauge=-1", "gauge=2", "gauge=bad"]) {
    const result = await run(options);
    assert.notEqual(result.exitCode, 0, options);
    assert.ok(result.stderr.includes("ebur128:"), result.stderr);
    assert.equal(result.volume.readFileSync("/out.pcm", "utf8"), "keep", options);
  }
});
