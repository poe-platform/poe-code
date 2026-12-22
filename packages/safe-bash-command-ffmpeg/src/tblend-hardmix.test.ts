import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

// SHA-256 of the complete two-frame raw outputs recorded with FFmpeg 7.0.2.
for (const [filter, digest] of [
  ["tblend=all_mode=hardmix", "dd90dd3a9a163e72cc04b668fbf0ba6efa2acafafd078d1f50352dbd4706da27"],
  ["tblend=all_mode=25", "dd90dd3a9a163e72cc04b668fbf0ba6efa2acafafd078d1f50352dbd4706da27"],
  ["tblend=c0_mode=hardmix", "f59f27b4e3cf1899e94cc797a1b7bf3b17309b49e9fabcbc7725b4029f704aa7"],
  ["tblend=c2_mode=25", "c99afabc9b1cc60e63282446bc433717b982d88881dfbda0f9fc80cae27b92ea"],
  ["tblend=all_mode=hardmix+0", "dd90dd3a9a163e72cc04b668fbf0ba6efa2acafafd078d1f50352dbd4706da27"],
  ["sendcmd=c='0 tblend all_mode hardmix',tblend", "dd90dd3a9a163e72cc04b668fbf0ba6efa2acafafd078d1f50352dbd4706da27"],
  ["sendcmd=c='0 tblend all_mode 25',tblend", "dd90dd3a9a163e72cc04b668fbf0ba6efa2acafafd078d1f50352dbd4706da27"]
] as const) {
  it(`matches native adjacent-frame hardmix for ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x16",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
        "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 1536);
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

for (const [format, maximum] of [["gray", 255], ["gray16le", 65535], ["yuv444p10le", 1023]] as const) {
  it(`uses the inclusive hardmix threshold and integer opacity conversion for ${format}`, async () => {
    const encode = (values: number[]) => {
      if (format === "gray") return Buffer.from(values);
      const bytes = Buffer.alloc(values.length * 2);
      values.forEach((value, i) => bytes.writeUInt16LE(value, i * 2));
      return bytes;
    };
    const planes = format === "yuv444p10le" ? 3 : 1;
    const previous = [0, maximum, maximum - 21, maximum - 20, maximum - 19, 0];
    const current = [0, maximum, 20, 20, 20, maximum];
    const source = encode([...Array<number[]>(planes).fill(previous).flat(), ...Array<number[]>(planes).fill(current).flat()]);
    for (const [opacity, expected] of [
      [1, [0, maximum, 0, maximum, maximum, maximum]],
      [0.5, [0, maximum, 10, Math.floor((maximum + 20) / 2), Math.floor((maximum + 20) / 2), maximum]]
    ] as const) {
      const volume = Volume.fromJSON({ "/in": source });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "3x2",
          "-framerate", "4", "-i", "/in", "-vf", `tblend=all_mode=hardmix:all_opacity=${opacity}`,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), encode(Array.from({ length: planes }, () => [...expected]).flat()));
    }
  });
}
