import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 WASM RGB samples; n7.0.2 also requires these 32-bit layouts.
for (const [filter, format, rgbHash] of [
  ["epx", "argb", "665ef574cd7ef7d8c4ac6e5be97ee5f4cfc4479a7f37c80e95212c0302aa2bd8"],
  ["hqx", "bgra", "7addf81ed063ef0f999bbaf54b1656315e1c1a66c9a13ab39c8bd1ad8706a657"],
  ["xbr", "bgr0", "6708cc09e16d769e0836ae9522fe4c363eb6e058fac8a866cfd7744548759e52"]
] as const) {
  it(`bundled ${filter} retains its native ${format} layout unless RGB24 is requested`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      // Six patterned 32x24 RGB24 frames, including distinct data in every frame.
      const input = Buffer.concat(Array.from({ length: 6 }, (_, frame) => Buffer.concat(
        Array.from({ length: 3 }, (_, block) => Buffer.from(Array.from({ length: 768 }, (_, i) =>
          (i * 13 + Math.floor(i / 32) * 9 + block * 71 + frame * 67) % 256))))));
      await writeFuseFile(fs, "/in", input);
      let diagnostic = "";
      const signal = AbortSignal.timeout(10000);
      // Separate invocations keep another output's header from interrupting showinfo records.
      for (const output of ["/native", "/rgb"]) {
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs,
          args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24",
            "-video_size", "32x24", "-framerate", "25", "-i", "/in",
            "-vf", output === "/native" ? `${filter},showinfo` : filter, "-vsync", "0",
            ...(output === "/rgb" ? ["-pix_fmt", "rgb24"] : []), "-f", "rawvideo", output],
          cwd: "/", env: {}, signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
      }
      const frames = diagnostic.split("\n").filter(line => line.includes("Parsed_showinfo") && line.includes("fmt:"));
      assert.equal(frames.length, 6, diagnostic);
      for (const [index, frame] of frames.entries()) {
        assert.ok(frame.includes(`n:${String(index).padStart(4)} pts:`), frame);
        assert.ok(frame.includes(`fmt:${format} `), frame);
        assert.ok(frame.includes("s:96x72 "), frame);
      }
      const native = await readFuseFile(fs, "/native");
      assert.equal(native.byteLength, 6 * 96 * 72 * 4);
      const rgb = Buffer.alloc(6 * 96 * 72 * 3);
      for (let pixel = 0; pixel < rgb.length / 3; pixel++) {
        const offsets = format === "argb" ? [1, 2, 3] : [2, 1, 0];
        for (const [channel, offset] of offsets.entries()) rgb[pixel * 3 + channel] = native[pixel * 4 + offset]!;
        if (format !== "bgr0") assert.equal(native[pixel * 4 + (format === "argb" ? 0 : 3)], 255);
      }
      assert.equal(createHash("sha256").update(rgb).digest("hex"), rgbHash);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/rgb")), rgb);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
