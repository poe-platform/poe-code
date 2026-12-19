import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const rgba = Buffer.from(
  "43007d00c1000f016701c9013502ab022b03b5034904e7048f054106fd06c30793086d09510a3f0b370c390d450e5b0f7b10a511d91217145f15b1160d187319e31a5d1ce11d6f1f0721a92255240b26cb279529692b472d2f2f21311d33233533374d39713b9f3dd73f19426544bb461b49854bf94d7750ff5291552d58d35a",
  "hex"
);
const rgb = Buffer.alloc(4 * 4 * 3 * 2);
const yuv = Buffer.alloc(4 * 4 * 3 * 2);
for (let sample = 0; sample < 48; sample++) {
  rgb.writeUInt16LE((0x1234 + sample * 1319) % 65536, sample * 2);
  yuv.writeUInt16LE((67 + sample * 113) % 1024, sample * 2);
}

// Identity constraints must retain every source byte, including low bits and alpha.
for (const [format, input] of [["rgba64le", rgba], ["rgb48le", rgb], ["yuv444p10le", yuv]] as const) {
  for (const complex of [false, true]) {
    for (const filter of ["null", `format=pix_fmts=${format}`, `format=rgba|${format},format=${format}`]) {
      it(`preserves ${format} samples through ${complex ? "complex" : "simple"} ${filter}`, async () => {
        const volume = Volume.fromJSON({ "/in": input });
        const errors: Uint8Array[] = [];
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg",
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "1", "-i", "/in",
            ...(complex ? ["-filter_complex", `[0:v]${filter}[v]`, "-map", "[v]"] : ["-vf", filter]),
            "-pix_fmt", format, "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(volume.readFileSync("/out"), input);
        assert.deepEqual(volume.readFileSync("/in"), input);
      });
    }
  }
}
