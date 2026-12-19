import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

for (const [format, source, filter, expected] of [
  ["gray", "111c27323d48535e", "lut=c0=negval", "eee3d8cdc2b7aca1"],
  ["gray16le", "111c27323d48535e69747f8a95a0abb6", "lut=c0=val/2", "080e13191e24292f343a3f454a50555b"],
  ["gray16le", "111c27323d48535e69747f8a95a0abb6", "lut=c0=val", "111c27323d48535e69747f8a95a0abb6"],
  ["gray16le", "111c27323d48535e69747f8a95a0abb6", "null", "111c27323d48535e69747f8a95a0abb6"],
  ["gray16be", "00000001ffff800012340100fffe7fff", "lut=negval", "ff00feff00007f00ecccfe0000007f01"],
  ["gray16le", "00000100ffff008034120001feffff7f", "lut=c0=val*2", "0000020000ff00ff6824000200ff00ff"],
  ["gray16le", "00000100ffff008034120001feffff7f", "lut=c0=maxval", "00ff00ff00ff00ff00ff00ff00ff00ff"],
  ["gray16le", "00000100ffff008034120001feffff7f", "lut", "0000010000ff00803412000100ffff7f"],
  ["gray", "111c27323d48535e", "lut", "111c27323d48535e"],
  ["gray", "111c27323d48535e", "lut=c0=maxval", "ffffffffffffffff"],
  ["gray16le", "111c27323d48535e69747f8a95a0abb6", "lut=c0=minval", "00000000000000000000000000000000"]
] as const) {
  it(`matches native ${format} ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in.raw": Buffer.from(source, "hex") });
    const output: Uint8Array[] = [];
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "4x2", "-framerate", "1", "-i", "/in.raw", "-vf", filter,
        "-frames:v", "1", "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(output).toString("hex"), expected);
    assert.equal((volume.readFileSync("/in.raw") as Buffer).toString("hex"), source);
  });
}

for (const format of ["gray", "gray16le", "gray16be"] as const) {
  for (const [options, component, halves] of [
    ["y=val/2", "c0=val/2", true],
    ["u=0", "c1=0", false],
    ["v=0", "c2=0", false],
    ["c0=0:y=val/2", "c0=val/2", true],
    ["y=0:c0=val/2", "c0=val/2", true]
  ] as const) {
    it(`${format} lut ${options} matches ${component} across three frames`, async () => {
      const source = Buffer.alloc(48 * (format === "gray" ? 1 : 2));
      const expected = Buffer.alloc(source.length);
      for (let i = 0; i < 48; i++) {
        const value = 20 + 60 * Math.floor(i / 16) + 3 * (i % 16);
        const sample = format === "gray" ? value : value * 257;
        const result = halves ? Math.floor(sample / 2) : sample;
        if (format === "gray") { source[i] = sample; expected[i] = result; }
        else if (format === "gray16le") { source.writeUInt16LE(sample, i * 2); expected.writeUInt16LE(result, i * 2); }
        else { source.writeUInt16BE(sample, i * 2); expected.writeUInt16BE(result, i * 2); }
      }
      const volume = Volume.fromJSON({ "/in.raw": source });
      for (const expression of [component, options]) {
        const errors: Uint8Array[] = [];
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "3", "-i", "/in.raw", "-vf", `lut=${expression}`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "-y", "/out.raw"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(volume.readFileSync("/out.raw"), expected);
      }
      assert.deepEqual(volume.readFileSync("/in.raw"), source);
    });
  }
}
