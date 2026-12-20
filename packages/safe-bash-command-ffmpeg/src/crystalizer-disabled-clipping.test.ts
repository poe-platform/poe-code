import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import transitions from "./crystalizer-disabled-clipping.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 WASM output: packet boundaries, intensity commands,
// unclipped per-channel history, and a short final packet (19 samples/channel).
const cases = [...transitions];
for (const format of ["dbl", "fltp"]) {
  for (const channels of [2, 4]) {
    for (const clip of [0, 1]) {
      cases.push({
        name: `disabled ${format}, ${channels} channels, clipping ${clip}`,
        filter: `aformat=sample_fmts=${format},crystalizer=i=1:c=${clip}:enable=0`,
        channels,
        input: [1.5, -1.5, 0.75, -0.5].slice(0, channels),
        expected: (clip ? [1, -1, 0.75, -0.5] : [1.5, -1.5, 0.75, -0.5]).slice(0, channels)
      });
    }
  }
}

for (const { name, filter, channels, input, expected } of cases) {
  it(`crystalizer clips timeline-disabled frames: ${name}`, async () => {
    const volume = Volume.fromJSON({});
    const source = Buffer.alloc(input.length * 8);
    input.forEach((value, index) => source.writeDoubleLE(value, index * 8));
    volume.writeFileSync("/in.raw", source);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "1000", "-ac", String(channels),
        "-i", "/in.raw", "-af", filter, "-f", "f64le", "/out.raw"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out.raw") as Buffer;
    assert.equal(output.length, source.length);
    assert.deepEqual(expected.map((_, index) => output.readDoubleLE(index * 8)), expected);
  });
}
