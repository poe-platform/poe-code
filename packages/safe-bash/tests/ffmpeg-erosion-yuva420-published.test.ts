import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Two 16x12 YUVA420P frames: positive and negative center impulses in each plane.
const input = Buffer.concat([80, -40].flatMap(delta =>
  ([[192, 104], [48, 28], [48, 28], [192, 104]] as const).map(([size, center], plane) => {
    const bytes = Buffer.alloc(size, 56 + 27 * plane);
    bytes[center] = 56 + 27 * plane + delta;
    return bytes;
  })
));

// Complete two-frame output hashes recorded from FFmpeg 7.0.2.
for (const [filter, hash] of [
  ["erosion", "6a4261451e2fa67d866d74c14b0606d102f81520d7311ee1ae2035133894f84b"],
  ["erosion=threshold0=0", "901f8a896bf0758bfc69df2d515adb4403e7bca3126218c7f3a76b36680d0ac5"],
  ["erosion=threshold0=7", "ab89b5f8b8dacdadedc16bacdb89de731065098aa16e0756e426eff250c10798"],
  ["erosion=threshold1=0", "d8e5e36c05388efb64e508ec5f82d3fd16a2884f329f54724638c09147b1f700"],
  ["erosion=threshold1=7", "f99324c4c707f147fd1274d8ecf9d182f6f6c8af764b6844c72c0400ae4339b1"],
  ["erosion=threshold2=0", "6de908c4be09ecac89a87d02318ce302cb350d8a1708378baa2f5932f87345cd"],
  ["erosion=threshold2=7", "186f04bd6c317ad63b157459ecf865c15e4860a273ba8d06945e087542cec782"],
  ["erosion=threshold3=0", "1ec2e7485c4aedb4f0352316bcac8849fbfd4f5b5fa56a138caaa76582d94bcd"],
  ["erosion=threshold3=7", "2216a52573789f5d46f5a722693223e975eaea0a4e4fb6baf7552f343e836226"],
  ["null", "288dabf4e51bb458b2a19392459f52c85435a342d5e4dddddf35c30dc50d968b"]
] as const) {
  test(`bundled ffmpeg applies independent YUVA420P plane thresholds for ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva420p", "-video_size", "16x12",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-pix_fmt", "yuva420p", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 960);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak > input.length, "accounts for live runtime and output buffers");
    assert.ok(checks > 1, "checks the execution budget while running");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
