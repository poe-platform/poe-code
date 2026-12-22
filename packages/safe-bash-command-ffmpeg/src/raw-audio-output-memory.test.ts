import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { allMediaAsts, createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const [sampleRate, channels] of [[44100, 1], [44100, 2], [48000, 1]] as const) {
  for (const filter of ["anull", "volume=1", `aresample=${sampleRate}`]) {
    it(`accounts for quarter-second s16le output at ${sampleRate} Hz, ${channels} channels, ${filter}`, async () => {
      const frames = sampleRate / 4;
      const audio = Array.from({ length: channels }, (_, channel) =>
        Float64Array.from({ length: frames }, (_, frame) => ((frame + channel) % 512 - 256) / 32768));
      const wav = encodeWav({ sampleRate, channels: audio });
      const expected = Buffer.alloc(frames * channels * 2);
      for (let frame = 0; frame < frames; frame++) for (let channel = 0; channel < channels; channel++) {
        expected.writeInt16LE(audio[channel]![frame]! * 32768, (frame * channels + channel) * 2);
      }
      for (const remaining of [1, expected.length]) {
        const volume = Volume.fromJSON({ "/in.wav": Buffer.from(wav) });
        const limits = { maxMemoryBytes: Infinity, maxOutputBytes: expected.length };
        let budget: MediaBudgetTracker | undefined;
        let baseline = 0;
        let peak = 0;
        let stderr = "";
        const asts = allMediaAsts().map(ast => ast.id !== "s16le" ? ast : {
          ...ast,
          serialize(doc: Parameters<typeof ast.serialize>[0], options?: Parameters<typeof ast.serialize>[1]) {
            budget = options!.budget!;
            baseline = budget.getStats().currentMemoryBytes;
            // Isolate output admission from the independently charged input and filters.
            limits.maxMemoryBytes = baseline + remaining;
            return ast.serialize(doc, options);
          }
        });
        const result = await executeWithVolume(createFfmpegCommand({ asts, limits,
          onMetrics(stats) { peak = stats.peakMemoryBytes; }
        }), {
          command: "ffmpeg", args: ["-v", "error", "-i", "/in.wav", "-af", filter, "-f", "s16le", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.ok(budget, stderr);
        assert.equal(budget.getStats().currentMemoryBytes, 0, "execution must release its owned memory");
        if (remaining === 1) {
          assert.notEqual(result.exitCode, 0);
          assert.match(stderr, /maxMemoryBytes/);
          assert.ok(!volume.existsSync("/out") || volume.statSync("/out").size === 0);
        } else {
          assert.equal(result.exitCode, 0, stderr);
          assert.deepEqual(volume.readFileSync("/out"), expected);
          assert.ok(peak >= baseline + expected.length);
        }
      }
    });
  }
}
