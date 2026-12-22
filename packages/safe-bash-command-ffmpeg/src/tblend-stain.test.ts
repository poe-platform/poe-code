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
  ["tblend=all_mode=stain", "1048a3fc6dfb907c0c5049fdb12f0f7ad979ab4840fbed58967bc7f30453ca5a"],
  ["tblend=all_mode=37", "1048a3fc6dfb907c0c5049fdb12f0f7ad979ab4840fbed58967bc7f30453ca5a"],
  ["tblend=c0_mode=stain", "bc2e366c6742f4344ac3e03f9db3449a0d87678a363eb56c0d81fb7a5d9e6973"],
  ["tblend=c2_mode=37", "82dc3d9f9c80efd1e451327f724721df1cf97f90d999e65600de5d8e7a817bcf"],
  ["tblend=all_mode=stain+0", "1048a3fc6dfb907c0c5049fdb12f0f7ad979ab4840fbed58967bc7f30453ca5a"],
  ["sendcmd=c='0 tblend all_mode stain',tblend", "1048a3fc6dfb907c0c5049fdb12f0f7ad979ab4840fbed58967bc7f30453ca5a"],
  ["sendcmd=c='0 tblend all_mode 37',tblend", "1048a3fc6dfb907c0c5049fdb12f0f7ad979ab4840fbed58967bc7f30453ca5a"]
] as const) {
  it(`matches native adjacent-frame stain for ${filter}`, async () => {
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

for (const [format, maximum] of [["gray", 255], ["gray16le", 65535]] as const) {
  it(`converts stain to the sample width after applying opacity for ${format}`, async () => {
    const encode = (values: number[]) => {
      if (format === "gray") return Buffer.from(values);
      const bytes = Buffer.alloc(values.length * 2);
      values.forEach((value, i) => bytes.writeUInt16LE(value, i * 2));
      return bytes;
    };
    const previous = [0, maximum, maximum - 21, maximum - 20, maximum - 19, 0];
    const current = [0, maximum, 20, 20, 20, maximum];
    const source = encode([...previous, ...current]);
    for (const [opacity, expected] of [
      [1, [maximum - 1, 0, 0, maximum, maximum - 1, maximum]],
      [0.5, [maximum, Math.floor(maximum / 2), (maximum + 21) / 2, (maximum + 19) / 2, (maximum + 19) / 2, maximum]]
    ] as const) {
      const volume = Volume.fromJSON({ "/in": source });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "3x2",
          "-framerate", "4", "-i", "/in", "-vf", `tblend=all_mode=stain:all_opacity=${opacity}`,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), encode([...expected]));
    }
  });
}
