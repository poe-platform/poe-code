import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete grayscale frames recorded with FFmpeg n7.0.2, one filter thread.
// Frames 0–1 precede the transition, 2–6 cover its five ticks, 7–9 follow it.
const references = [
  { width: 13, height: 9, hashes: [
    "c295d23077d2bf671cb54c6a88b650803e50d5c416973b729ea04a82223392c6",
    "a5365cf0bd8796d6d85bfd855634e15d070775e89b2de887a2b7dade09f0bc2b",
    "b1f80c2fe0db84b60b19959de1a75f54eb275a771fd8b5c633857431e494b2bf",
    "16560d86be77b44a0a0c90dc4423ca7f8effb9b170609a5b78b7086c4db93aa9",
    "182758332d518d85f9a24d3932465356a5ce8173595f84820096e043df1d941c",
    "8d4803e88802e6d44a89d2e6d3729629b41a39d157d3bec29a8185b6e024a631",
    "517418f93c5797c58534e9060a581ebbe5296301527e605097bd1a8b447287fd",
    "8def0f94854470333b259fe27dcbcf7d640ac97b714415b4afe1955c5cd8e7f0",
    "b76bf3ff14177642b3986afaed79d992bab30f99e0bc1fdff3ac5098b368a8b0",
    "2f4b92cbcf8f6f7d2e63d96a1c390c7fd2a02518deb0c8582cbb4378265e229b"
  ] },
  { width: 18, height: 12, hashes: [
    "3a4387775f080f0dfbfd34ca1b6c5a61496f688b565bea504cf6efedb04ebbab",
    "dac6545c4c9d5afd24cbec9fe3c88cc535d335ed0b27e88fc45066b29a3e4efe",
    "cc1440cda012e6794cf10664aa2484e8c16c4b69578d04b9ea4074c0b2077bd3",
    "67d8af7d0292eb3ff70bef62a7d9c2572ad7691d4a8b5d955feae8b89f969d25",
    "6d9d7f8692a40cf55fb012de46f563f32f8d6416b3a64487120804454121db98",
    "ef4deff2f1951efa07a6e3364fe5c957717cb10a3ced07b3e3d77e2a7332a290",
    "d72d89da44969f48679cd68b85bb17b69418fcbceddc75fd9fca93a75cb6d99c",
    "b8f87a2c862eca4951857b8d238a115d84ffe3987f71bfa6ad9725d5382fdd8f",
    "b99a1e7133d73ff0b9ba7e2a25c3b07fea4dce494d6a24e545a9e15ecbd8f748",
    "3adcca539ffdcce52f6dfb88d85c0be780f3f3359374719bc91c1457e230761a"
  ] }
];

for (const { width, height, hashes } of references) {
  it(`hblur matches native float32 averages and mixing at ${width}x${height}`, async () => {
    const pixels = width * height;
    const inputs = [0, 1].map(clip => Buffer.from(Array.from({ length: pixels * 8 }, (_, i) => {
      const x = i % width, y = Math.floor(i / width) % height, frame = Math.floor(i / pixels);
      return (11 + 37 * x + 43 * y + 17 * frame + 103 * clip) % 256;
    })));
    const volume = Volume.fromJSON({ "/a": inputs[0]!, "/b": inputs[1]! });
    const options = ["-f", "rawvideo", "-framerate", "5", "-pixel_format", "gray", "-video_size", `${width}x${height}`];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", ...options, "-i", "/a", ...options, "-i", "/b",
        "-filter_complex", "[0:v][1:v]xfade=transition=hblur:duration=1:offset=0.4",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, pixels * 10);
    for (const [frame, hash] of hashes.entries()) {
      assert.equal(createHash("sha256").update(output.subarray(frame * pixels, (frame + 1) * pixels)).digest("hex"), hash, `frame ${frame}`);
    }
  });
}
