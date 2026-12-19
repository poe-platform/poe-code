import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg af_astats.c retains last_non_zero when reset_stats clears zero_runs.
// Counts from the native-validated 131-sample PCM16 reproduction at 8 kHz.
for (const [frameSize, reset, crossings] of [
  [16, 0, [[9, 19, 28, 36, 46, 49, 49, 49, 49], [10, 19, 28, 37, 47, 49, 49, 49, 49]]],
  [16, 1, [[9, 10, 9, 8, 10, 3, 0, 0, 0], [10, 9, 9, 9, 10, 2, 0, 0, 0]]],
  [16, 2, [[9, 19, 9, 17, 10, 13, 0, 0, 0], [10, 19, 9, 18, 10, 12, 0, 0, 0]]],
  [47, 0, [[27, 49, 49], [28, 49, 49]]],
  [47, 1, [[27, 22, 0], [28, 21, 0]]],
  [47, 2, [[27, 49, 0], [28, 49, 0]]]
] as const) {
  for (const channels of [1, 2]) {
    it(`astats reset=${reset} retains channel signs (${channels} channels, ${frameSize} samples/frame)`, async () => {
      const input = Buffer.alloc(131 * channels * 2);
      for (let i = 0; i < 131; i++) {
        for (let channel = 0; channel < channels; channel++) {
          input.writeInt16LE(i < 83 ? [0, 8192, -4096, 4096, 4096, -8192, 0][(i + channel) % 7]! : 1024 * (channel + 1), (i * channels + channel) * 2);
        }
      }
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const mask = "Peak_level+Peak_count+Zero_crossings+Zero_crossings_rate";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels), "-i", "/in", "-af",
          `asetnsamples=n=${frameSize}:p=0,asetpts=PTS+8000,ametadata=add:key=audit:value=kept,astats=metadata=1:reset=${reset}:measure_perchannel=${mask}:measure_overall=${mask},ametadata=print:file=/tags`,
          "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), input);
      const frames = String(volume.readFileSync("/tags", "utf8")).trim().split("frame:").slice(1);
      assert.equal(frames.length, crossings[0].length);
      for (const [n, frame] of frames.entries()) {
        const [header, ...lines] = frame.trim().split("\n");
        const start = reset ? Math.floor(n / reset) * reset * frameSize : 0;
        const end = Math.min(131, (n + 1) * frameSize);
        assert.equal(header, `${n}    pts:${8000 + n * frameSize}    pts_time:${Number(((8000 + n * frameSize) / 8000).toPrecision(6))}`);
        const tags = Object.fromEntries(lines.map(line => line.split("=")));
        assert.equal(tags.audit, "kept");
        for (let channel = 0; channel < channels; channel++) {
          const count = crossings[channel]![n]!;
          const prefix = `lavfi.astats.${channel + 1}.`;
          assert.equal(tags[`${prefix}Zero_crossings`], count.toFixed(6));
          // Native printf rounds the exact halfway value 49/128 to even.
          assert.equal(tags[`${prefix}Zero_crossings_rate`], count === 49 && end - start === 128 ? "0.382812" : (count / (end - start)).toFixed(6));
          const samples = Array.from({ length: end - start }, (_, i) => input.readInt16LE(((start + i) * channels + channel) * 2));
          const peak = Math.max(...samples.map(Math.abs));
          assert.equal(tags[`${prefix}Peak_level`], (20 * Math.log10(peak / 32767)).toFixed(6));
          assert.equal(tags[`${prefix}Peak_count`], samples.filter(sample => Math.abs(sample) === peak).length.toFixed(6));
        }
      }
    });
  }
}

for (const metadata of [0, 1]) {
  for (const reset of [1, 2]) {
    it(`astats reset=${reset}, metadata=${metadata} carries signs through silent intervals`, async () => {
      const samples = [8192, 8192, 0, 0, 0, 0, 0, 0, 4096, 4096, 4096, 4096];
      const input = Buffer.alloc(samples.length * 2);
      samples.forEach((sample, i) => input.writeInt16LE(sample, i * 2));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "-af",
          `asetnsamples=n=2:p=0,astats=metadata=${metadata}:reset=${reset}:measure_perchannel=Zero_crossings+Zero_crossings_rate:measure_overall=none`, "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "Channel: 1\nZero crossings: 0\nZero crossings rate: 0.000000\n");
      assert.deepEqual(volume.readFileSync("/out"), input);
    });
  }
}
