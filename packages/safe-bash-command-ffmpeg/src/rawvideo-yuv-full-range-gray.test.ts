import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const ramp = [0, 1, 15, 16, 17, 20, 32, 64, 100, 127, 128, 200, 234, 235, 240, 255];
// FFmpeg 7.0.2 recordings for two frames. "--" excludes bytes that differ
// between scalar, single-thread and 16-thread reference dithering.
for (const [depth, size, expected] of [
  [8, 8, "00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00"],
  [8, 16, "00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00010f1011142040647f80c8eaebf0ff00"],
  [10, 8, "00010f101114204064----c7--ea--fe00010f101114204064----c7--ea--fe00010f101114204064----c7--ea--fe00010f101114204064----c7--ea--fe010f1011142040647f----e9--ef--00010f1011142040647f----e9--ef--00010f1011142040647f----e9--ef--00010f1011142040647f----e9--ef--00"],
  [10, 16, "00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe00010f1011142040647f7fc7e9eaeffe00010f10111420--64----c7--ea--fe010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00010f1011142040647f80c7e9eaeffe00010f1011142040--7f----e9--ef--00"],
  [16, 8, "00010f1011142040--7e7fc7e9eaeffe00010f1011142040--7e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00010f1011142040--7e7fc7e9eaeffe010f101114203f637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe00"],
  [16, 16, "00010f1011142040637e7fc7e9eaeffe00010f1011--20----7e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00010f--11--20----7e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00--0f1011--20--637e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00010f--111420----7e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00010f1011--20----7e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00010f--11--20----7e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00--0f1011--20--637e7fc7e9eaeffe00010f1011142040637e7fc7e9eaeffe00010f--111420----7e7fc7e9eaeffe010f101114203f637e7fc7e9eaeffe0001--101114----637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe00010f10--14----637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe0001--101114----637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe00010f10--14----637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe0001--101114----637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe00010f10--14----637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe0001--101114----637e7fc7e9eaeffe00010f101114203f637e7fc7e9eaeffe00010f10--14----637e7fc7e9eaeffe00"]
] as const) {
  const formats = depth === 8 ? ["yuv420p", "yuv422p", "yuv444p", "yuva420p", "yuva444p"]
    : [`yuv420p${depth}le`, `yuv444p${depth}le`];
  for (const format of formats) for (const colored of [false, true]) {
    it(`preserves full-range ${format} luma in two ${size}x${size} gray frames (colored=${colored})`, async () => {
      const pixels = size * size;
      const chroma = format.includes("444") ? pixels : format.includes("422") ? pixels / 2 : pixels / 4;
      const samples = pixels + chroma * 2 + (format.startsWith("yuva") ? pixels : 0);
      const bytes = depth === 8 ? 1 : 2;
      const input = Buffer.alloc(samples * bytes * 2);
      for (let frame = 0; frame < 2; frame++) for (let sample = 0; sample < samples; sample++) {
        const value = (sample < pixels ? ramp[(sample + frame) % ramp.length]!
          : sample < pixels + chroma ? colored ? 16 : 128
          : sample < pixels + chroma * 2 ? colored ? 240 : 128 : 255) * 2 ** (depth - 8);
        const offset = (frame * samples + sample) * bytes;
        if (bytes === 1) input[offset] = value;
        else input.writeUInt16LE(value, offset);
      }
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${size}x${size}`, "-framerate", "4", "-color_range", "pc", "-i", "/in",
          "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, pixels * 2);
      for (let pixel = 0; pixel < output.length; pixel++) {
        const byte = expected.slice(pixel * 2, pixel * 2 + 2);
        if (byte !== "--") assert.equal(output[pixel], Number.parseInt(byte, 16), `byte ${pixel}`);
      }
    });
  }
}
