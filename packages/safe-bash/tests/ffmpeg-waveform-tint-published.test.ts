import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: two 40x24 YUV444P frames at 4 fps.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-waveform-tint.json.gz", import.meta.url))).toString()) as {
  inputHex: string; hashes: Record<string, string>;
};
const input = Buffer.from(fixture.inputHex, "hex");

for (const format of ["yuv444p", "rgb24"]) {
  test(`bundled waveform applies chroma tints only to YUV traces (${format})`, async () => {
    let baseline: Buffer | undefined;
    for (const [option, u, v] of [
      ["tint0=0", 127, 127],
      ["tint0=0.5", 191, 127],
      ["tint1=-0.5", 127, 63],
      ["t0=0.5", 191, 127],
      ["t1=-0.5", 127, 63]
    ] as const) {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "", reserved = 0, checks = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "40x24", "-framerate", "4", "-i", "/in", "-vf", `waveform=${option}`,
            "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) {
            assert.ok(checks > 0, "check the caller budget before admitting memory");
            assert.ok(bytes >= 512 * 1024 * 1024, "account for the WASM heap and frame storage");
            reserved += bytes;
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.length, 40 * 256 * 3 * 2);
        baseline ??= output;
        if (format === "yuv444p") {
          assert.equal(createHash("sha256").update(output).digest("hex"), fixture.hashes[option], option);
          const expected = Buffer.alloc(output.length);
          const planeSize = 40 * 256;
          for (let frame = 0; frame < 2; frame++) {
            const offset = frame * planeSize * 3;
            expected.fill(127, offset + planeSize, offset + planeSize * 3);
            for (let pixel = 0; pixel < 40 * 24; pixel++) {
              const hit = offset + (255 - input[frame * 40 * 24 * 3 + pixel]!) * 40 + pixel % 40;
              expected[hit] = Math.min(255, expected[hit]! + 10);
              expected[hit + planeSize] = u;
              expected[hit + planeSize * 2] = v;
            }
          }
          assert.deepEqual(output, expected, `${option}: tint only hit locations, leaving the background neutral`);
          assert.equal(output.reduce((count, value, index) => count + Number(value !== baseline![index]), 0),
            option === "tint0=0" ? 0 : 1868, option);
        } else {
          assert.deepEqual(output, baseline, `${option}: RGB is unaffected by chroma tints`);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1, "keep consulting the caller budget during processing");
        assert.equal(reserved, 0, "release frame and runtime memory");
      } finally {
        await fs.destroy();
      }
    }
  });
}
