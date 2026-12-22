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
  ["tblend=all_mode=darken", "90191e03047648410aa6e1d3de327c6e783fbe1d5fc1353224a61430711ecb2a"],
  ["tblend=all_mode=5", "90191e03047648410aa6e1d3de327c6e783fbe1d5fc1353224a61430711ecb2a"],
  ["tblend=c0_mode=darken", "3550d26f92fa8ebaa905300aa9d2d1bb06cb97b3555093fdc294e12c4776f942"],
  ["tblend=c2_mode=5", "201b88b1e60e134dfabf3ca08f6c06d077c33a14f91ac4d2b54d0e56f8774227"],
  ["tblend=all_mode=darken+0", "90191e03047648410aa6e1d3de327c6e783fbe1d5fc1353224a61430711ecb2a"],
  ["sendcmd=c='0 tblend all_mode darken',tblend", "90191e03047648410aa6e1d3de327c6e783fbe1d5fc1353224a61430711ecb2a"],
  ["sendcmd=c='0 tblend all_mode 5',tblend", "90191e03047648410aa6e1d3de327c6e783fbe1d5fc1353224a61430711ecb2a"]
] as const) {
  it(`matches native adjacent-frame darken for ${filter}`, async () => {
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

it("darkens packed RGB and alpha after the native planar conversion", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.from([50, 30, 212, 255, 120, 180, 60, 128, 80, 140, 190, 32]) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "1x1",
      "-framerate", "4", "-i", "/in", "-vf", "tblend=all_mode=darken", "-fps_mode", "passthrough",
      "-pix_fmt", "gbrap", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  // GBR ordering; swscale converts packed alpha 128 to planar alpha 129.
  assert.deepEqual(volume.readFileSync("/out"), Buffer.from([30, 60, 50, 129, 140, 60, 80, 32]));
});
