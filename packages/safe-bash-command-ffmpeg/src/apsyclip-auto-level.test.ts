import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { psychoacousticClip } from "./audio-apsyclip.js";
import { createFfmpegCommand } from "./index.js";
import cases from "./fixtures/apsyclip-auto-level.json" with { type: "json" };

// Complete FFmpeg 5.1.4 WASM PCM references, also verified against the 7.0.2
// no-clipping invariant: three-hop delay followed by the current output gain.
for (const { name, rate, channels, frames, filter, sha256 } of cases) {
  it(`applies apsyclip timed output options: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(frames * channels * 2);
    for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
      input.writeInt16LE((i * (c + 3) * 37) % 1023 - 511, (i * channels + c) * 2);
    }
    await writeFuseFile(fs, "/in", input);
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      args: ["-v", "error", "-f", "s16le", "-ar", String(rate), "-ac", String(channels),
        "-i", "/in", "-af", filter, "-f", "s16le", "pipe:1"],
      command: "ffmpeg", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(chunk) { chunks.push(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.concat(chunks);
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
  });
}

it("toggles automatic level without resetting clipping history or changing bypassed hops", async () => {
  const hop = 64;
  const channels = [Float32Array.from({ length: 10 * hop + 17 }, (_, i) => ((i * 37) % 101 - 50) / 64)];
  const filter = "apsyclip=clip=0.25:iterations=3:enable=not(eq(n,6))";
  const control = await psychoacousticClip(channels, 8000, filter, [], new MediaBudgetTracker());
  const actual = await psychoacousticClip(channels, 8000, filter, [], new MediaBudgetTracker(), undefined, [
    { sample: 4 * hop, action: "level", expression: "yes" },
    { sample: 5 * hop, action: "level", expression: "2" },
    { sample: 5 * hop, action: "level", expression: "invalid" },
    { sample: 5 * hop, action: "level", expression: "" },
    { sample: 7 * hop, action: "level", expression: "off" }
  ]);
  const expected = control.channels[0]!.map((value, i) =>
    i >= 4 * hop && i < 7 * hop && Math.floor(i / hop) !== 6 ? value * 4 : value);
  assert.deepEqual(actual.channels[0], expected);
});
