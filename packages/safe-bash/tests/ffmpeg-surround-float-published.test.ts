import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg's floating SWR matrix keeps unit front gain, sqrt(1/2) center/surround
// gain and zero LFE gain. Integer output normalizes the row to one.
const expected = [
  0.125, 0, 0, 0.125,
  0.08838834764831845, 0.08838834764831845,
  0, 0, 0.08838834764831845, 0, 0, 0.08838834764831845,
  0.3017766952966369, 0.3017766952966369
];

for (const mask of [undefined, 0x3f, 0x60f]) for (const input of ["/in.wav", "pipe:0"]) {
  test(`bundled ffmpeg preserves 5.1 floating gain (mask ${mask}, ${input})`, async () => {
    // Independently encode IEEE f64 WAV with one frame per isolated speaker,
    // followed by their sum. Extensible masks cover back and side surrounds.
    const headerSize = mask === undefined ? 44 : 68;
    const wav = Buffer.alloc(headerSize + 7 * 6 * 8);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(headerSize - 28, 16);
    wav.writeUInt16LE(mask === undefined ? 3 : 0xfffe, 20);
    wav.writeUInt16LE(6, 22);
    wav.writeUInt32LE(48000, 24);
    wav.writeUInt32LE(48000 * 48, 28);
    wav.writeUInt16LE(48, 32);
    wav.writeUInt16LE(64, 34);
    if (mask !== undefined) {
      wav.writeUInt16LE(22, 36);
      wav.writeUInt16LE(64, 38);
      wav.writeUInt32LE(mask, 40);
      wav.set(Buffer.from("0300000000001000800000aa00389b71", "hex"), 44);
    }
    wav.write("data", headerSize - 8);
    wav.writeUInt32LE(wav.length - headerSize, headerSize - 4);
    for (let frame = 0; frame < 7; frame++) for (let speaker = 0; speaker < 6; speaker++) {
      wav.writeDoubleLE(frame === speaker || frame === 6 ? 0.125 : 0, headerSize + (frame * 6 + speaker) * 8);
    }

    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", wav);
      for (const [options, format, gain] of [
        [["-ac", "2"], "f64le", 1],
        [["-af", "aresample=ochl=stereo:osf=dbl"], "f64le", 1],
        [["-ac", "2", "-rematrix_maxval", "1"], "f64le", 1 / (1 + Math.SQRT2)],
        [["-ac", "2"], "s16le", 1 / (1 + Math.SQRT2)]
      ] as const) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-y", "-v", "error", "-i", input, ...options, "-f", format, "/out.raw"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {
            if (input === "pipe:0") for (let offset = 0; offset < wav.length; offset += 17) yield wav.subarray(offset, offset + 17);
          })(),
          stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const bytes = Buffer.from(await readFuseFile(fs, "/out.raw"));
        const size = format === "f64le" ? 8 : 2;
        assert.equal(bytes.length, expected.length * size);
        for (const [index, sample] of expected.entries()) {
          if (format === "f64le") {
            // Upstream stores the default center/surround mix levels as floats.
            assert.ok(Math.abs(bytes.readDoubleLE(index * size) - sample * gain) < 1e-8,
              `${options.join(" ")}: sample ${index}: ${bytes.readDoubleLE(index * size)} must equal ${sample * gain}`);
          } else {
            assert.equal(bytes.readInt16LE(index * size), Math.round(sample * gain * 32768));
          }
        }
      }
    } finally { await fs.destroy(); }
  });
}
