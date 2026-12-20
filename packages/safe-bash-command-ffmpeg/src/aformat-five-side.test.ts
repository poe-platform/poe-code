import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 7.0.2 and 5.1.4 agree: default center/surround mix levels are
// float options, promoted to double for f64le. Speakers are FL, FR, FC, SL, SR.
const q = Math.fround(Math.SQRT1_2);
const gains = [[1, 0], [0, 1], [q, q], [q, 0], [0, q]];

for (const [frames, filter, graph] of [
  [65, "aformat=sample_fmts=dblp:channel_layouts=stereo", false],
  [257, "aformat=sample_fmts=dblp:channel_layouts=stereo", false],
  [1025, "aformat=sample_fmts=dblp:channel_layouts=stereo", false],
  [65, "aformat=sample_fmts=dblp:channel_layouts=stereo", true],
  [65, "aresample=osf=dblp:ochl=stereo", false]
] as const) {
  it(`downmixes ${frames} isolated-speaker 5.0(side) frames with ${filter} (graph=${graph})`, async () => {
    const input = Buffer.alloc(frames * 5 * 8);
    const expected = Buffer.alloc(frames * 2 * 8);
    for (let frame = 0; frame < frames; frame++) {
      const speaker = frame % 5;
      const sample = (frame % 2 === 0 ? -1 : 1) / 8;
      input.writeDoubleLE(sample, (frame * 5 + speaker) * 8);
      for (let channel = 0; channel < 2; channel++) {
        expected.writeDoubleLE(sample * gains[speaker]![channel]! + 0, (frame * 2 + channel) * 8);
      }
    }
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "5",
        "-channel_layout", "5.0(side)", "-i", "/in", ...(graph
          ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "f64le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length / (2 * 8), frames);
    assert.deepEqual(output, expected);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
