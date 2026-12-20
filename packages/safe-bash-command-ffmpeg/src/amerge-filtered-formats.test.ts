import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// Complete reversed output from FFmpeg 5.1.4 WASM, scaled by 32768.
// These cases exercise branch narrowing and clipping without downstream volume.
const cases = [
  { formats: ["s16", "s32", "dbl"], explicitDouble: false,
    samples: [
      3, 5, 11, -2, -4, -7, 1, 1, 3,
      -16384, -32768, -32768, 16384, 32767, 32767, 8192, 16384, 32767,
      -4096, -8192, -16384, 2048, 4096, 8192, -2, -5, -10,
      -2, -3, -6, 2, 5, 10, 2, 3, 6,
      0, 1, 2
    ] },
  { formats: ["s16", "s32", "dbl"], explicitDouble: true,
    samples: [
      3, 5.5, 11, -2, -3.5, -7, 1, 1.5, 3,
      -16384, -32768, -65536, 16384, 32767.99998474121, 65536, 8192, 16384, 32768,
      -4096, -8192, -16384, 2048, 4096, 8192, -2, -5, -10,
      -2, -3, -6, 2, 5, 10, 2, 3, 6,
      0, 1, 2
    ] },
  { formats: ["s32", "dbl", "s16"], explicitDouble: false,
    samples: [
      2.75, 5.5, 11, -1.75, -3.5, -7, 0.75, 1.5, 3,
      -16384, -32768, -32768, 16384, 32767.99998474121, 32767, 8192, 16384, 32767,
      -4096, -8192, -16384, 2048, 4096, 8192, -2.5, -5, -10,
      -1.5, -3, -6, 2.5, 5, 10, 1.5, 3, 6,
      0.5, 1, 2
    ] },
  { formats: ["s32", "dbl", "s16"], explicitDouble: true,
    samples: [
      2.75, 5.5, 11, -1.75, -3.5, -7, 0.75, 1.5, 3,
      -16384, -32768, -32768, 16384, 32768, 32767, 8192, 16384, 32767,
      -4096, -8192, -16384, 2048, 4096, 8192, -2.5, -5, -10,
      -1.5, -3, -6, 2.5, 5, 10, 1.5, 3, 6,
      0.5, 1, 2
    ] },
  { formats: ["dbl", "s16", "s32"], explicitDouble: false,
    samples: [
      2.75, 6, 11, -1.75, -4, -7, 0.75, 2, 3,
      -16384, -32768, -32768, 16384, 32767, 32767.99998474121, 8192, 16384, 32767.99998474121,
      -4096, -8192, -16384, 2048, 4096, 8192, -2.5, -5, -10,
      -1.5, -3, -6, 2.5, 5, 10, 1.5, 3, 6,
      0.5, 1, 2
    ] },
  { formats: ["dbl", "s16", "s32"], explicitDouble: true,
    samples: [
      2.75, 6, 11, -1.75, -4, -7, 0.75, 2, 3,
      -16384, -32768, -32768, 16384, 32767, 32767.99998474121, 8192, 16384, 32767.99998474121,
      -4096, -8192, -16384, 2048, 4096, 8192, -2.5, -5, -10,
      -1.5, -3, -6, 2.5, 5, 10, 1.5, 3, 6,
      0.5, 1, 2
    ] }
];

for (const { formats, explicitDouble, samples } of cases) {
  for (const packet of [3, 7]) {
    it(`amerge negotiates filtered ${formats.join("/")} (double=${explicitDouble}, packet=${packet})`, async () => {
      const volume = Volume.fromJSON({});
      const input = [2, 6, 10, -6, -10, 8192, -16384, 32768, 65536, -65536, 3, -7, 11];
      const bytes = Buffer.alloc(input.length * 8);
      input.forEach((value, index) => bytes.writeDoubleLE(value / 131072, index * 8));
      volume.writeFileSync("/in", bytes);
      const branches = formats.map((format, index) =>
        `[a${index}]volume=${2 ** index}:precision=double,aformat=sample_fmts=${format}:channel_layouts=mono` +
        `${explicitDouble ? ",aformat=sample_fmts=dbl:channel_layouts=mono" : ""}[x${index}]`);
      const graph = [`[0:a]asetnsamples=n=${packet}:p=0,asplit=3[a0][a1][a2]`, ...branches,
        "[x0][x1][x2]amerge=inputs=3,areverse[o]"].join(";");
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-filter_complex", graph, "-map", "[o]", "-f", "f64le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, samples.length * 8);
      assert.deepEqual(samples.map((_, index) => output.readDoubleLE(index * 8) * 32768), samples);
    });
  }
}
