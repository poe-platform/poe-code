import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Exact binary fractions, expressed in PCM16 units. Recorded FFmpeg 5.1.4
// outputs distinguish arithmetic S32 narrowing from nearest-even DBL conversion.
const input = [0.5, 1.5, 2.5, -1.5, -2.5, 2048, -4096, 4096, 2048, -2048, 0.75, -1.75, 2.75];
for (const [secondFormat, explicitDouble, tail] of [
  ["s32", false, [5, -4, 1]],
  ["s32p", false, [5, -4, 1]],
  ["dbl", false, [6, -4, 2]],
  ["s32", true, [5.5, -3.5, 1.5]]
] as const) {
  for (const packet of [3, 7]) {
    for (const overlap of [0, 1]) {
      it(`acrossfade narrows filtered ${secondFormat}, double=${explicitDouble}, packet=${packet}, overlap=${overlap}`, async () => {
        const volume = Volume.fromJSON({});
        const bytes = Buffer.alloc(input.length * 8);
        input.forEach((value, index) => bytes.writeDoubleLE(value / 32768, index * 8));
        volume.writeFileSync("/in", bytes);
        const double = explicitDouble ? ",aformat=sample_fmts=dbl:channel_layouts=mono" : "";
        const stdout: Buffer[] = [];
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in", "-filter_complex",
            `[0:a]asetnsamples=n=${packet}:p=0,asplit=2[a][b];` +
            `[a]volume=1:precision=double,aformat=sample_fmts=s16:channel_layouts=mono${double},asetnsamples=n=${packet}:p=0[x0];` +
            `[b]volume=2:precision=double,aformat=sample_fmts=${secondFormat}:channel_layouts=mono${double},asetnsamples=n=${packet}:p=0[x1];` +
            `[x0][x1]acrossfade=ns=4:o=${overlap}:c1=nofade:c2=nofade,areverse[o]`,
            "-map", "[o]", "-f", "f64le", "pipe:1"],
          stdin: (async function* () {})(),
          stdout: { async write(chunk: Uint8Array) { stdout.push(Buffer.from(chunk)); } },
          stderr: { async write(chunk: Uint8Array) { stderr += new TextDecoder().decode(chunk); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.concat(stdout);
        const expected = [...tail, -4096, 4096, 8192, -8192, 4096, -5,
          ...(overlap ? [0, 3, 4, -2047] : [-3, 5, 3, 1, 3, -2, 1, -2048]),
          2048, 4096, -4096, 2048, -2, -2, 2, 2, 0];
        assert.deepEqual(Array.from({ length: output.length / 8 }, (_, index) => output.readDoubleLE(index * 8)),
          expected.map(value => value / 32768));
      });
    }
  }
}
