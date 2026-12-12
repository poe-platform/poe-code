import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "./index.js";

const input = readFileSync(new URL("./fixtures/mp4-ast/h264-b-frames.mp4", import.meta.url));

async function negate(filter: string, raw = false) {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/input.mp4", input);
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-i", "/input.mp4", "-vf", filter, "-frames:v", "1",
      ...(raw ? ["-f", "rawvideo", "-pix_fmt", "yuv420p"] : []), "/output.png"],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  return volume.readFileSync("/output.png") as Buffer;
}

// FFmpeg 9.0.2 reference pixels for the checked-in YUV420 H.264 clip.
for (const [filter, expected] of [
  ["negate=components=y", [250, 124, 255, 255]],
  ["negate=components=u+v", [8, 135, 0, 255]],
  ["negate=y", [250, 124, 255, 255]],
  ["negate=components=96", [8, 135, 0, 255]],
  ["negate", [130, 255, 3, 255]],
] as const) {
  it(`selects native YUV planes for ${filter}`, async () => {
    const output = decodeImage(await negate(filter));
    for (let channel = 0; channel < 4; channel++) {
      assert.ok(Math.abs(output.data[channel]! - expected[channel]!) <= 1,
        `channel ${channel}: ${output.data[channel]} != ${expected[channel]}`);
    }
  });
}

it("treats the none component mask like numeric zero on YUV planes", async () => {
  assert.deepEqual(await negate("negate=components=none", true), await negate("negate=components=0", true));
});

// FFmpeg n9.0.2-39-g7adfbe40dc-20261031, original YUV420 planes.
for (const [filter, digest] of [
  ["negate=components=y", "dbb65364b55a6cbd5a32f10e06749323f6fd3a5f3378700021d93cf3ee69b44f"],
  ["negate=components=u", "436b73264c4b4897f374c897e9be8c78e84cbbd375a7a3c1cf49ebfefd9dde2b"],
  ["negate=components=v", "db4892e1d15be575bf0c621e24238d644faa8a9361ec621984d022ba957f2db7"],
  ["negate=components=u+v", "5a3540f930d39238f248f8e7f3f62bfc7750ee8245181d7990b8f8e46e36f9fa"],
  ["negate=components=0", "237fecffe96f53bd805cd140f1726b2133a3d7384a7ea66cc6c85acdedb43a23"],
  ["negate=components=y,negate=components=u+v", "c02c69474ffdd05f7c909199a8300654b25ea869a4177f1e6c26cde4cb896951"],
  ["negate=components=y,negate=components=y", "237fecffe96f53bd805cd140f1726b2133a3d7384a7ea66cc6c85acdedb43a23"],
] as const) {
  it(`matches recorded FFmpeg planes for ${filter}`, async () => {
    const output = await negate(filter, true);
    assert.equal(output.length, 64 * 48 * 3 / 2);
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
  });
}
