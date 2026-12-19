import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete three-frame outputs from the FFmpeg n7.0.2 lowpass reference.
// RGB traces preserve background alpha; selected alpha accumulates intensity.
// Component masks count only available planes and retain R/G/B/A layout order.
for (const [format, components, mode, display, mirror, background, width, height, hash] of [
  ["gbrp", 1, 0, 0, 0, 0.25, 256, 3,
    "51781b081a4be5c052499469285ca521ef8e3cd496eddf88ff6ffc016e0266cf"],
  ["gbrp", 1, 0, 0, 1, 0.25, 256, 3,
    "dc191d016a04b0bbaf06977753413c6f975410b02e45d5c72db7be6ac617f2e4"],
  ["gbrp", 7, 0, 0, 0, 0.25, 256, 3,
    "b6e92e737543166106ab2413a0b09e779a3428d128a6a8d201714f09b84b1716"],
  ["gbrp", 7, 0, 1, 1, 0.25, 768, 3,
    "265c61da91358f9b503c9596463f4d85a1e7ffc9550b910bda5c579b6231aa22"],
  ["gbrp", 7, 0, 2, 0, 0.25, 256, 9,
    "e71b78029eb56a225dc66415a594729c6f7e1747f6d24954596e7b135ad7cb62"],
  ["gbrp", 7, 1, 0, 1, 0.25, 5, 256,
    "0a2550d25faba079d1ef16e08df20ec7146b5f6359e41b7017aaf2b985856b03"],
  ["gbrp", 7, 1, 1, 0, 0.25, 5, 768,
    "20d0548f4dfb0313d4eb5fc9045e71523803647cf8d7fec2c271ddfaf3efb802"],
  ["gbrp", 7, 1, 2, 1, 0.25, 15, 256,
    "c473331437ecf99840775620e329d647ffc52a8eb4f1a546b7320917fc8a7e00"],
  ["gbrp", 15, 0, 1, 0, 1, 768, 3,
    "3ede55e3572e477977281995b819da3d6002c71ef5b541c11451d0af0f5ee288"],
  ["gbrp", 15, 1, 2, 1, 1, 15, 256,
    "e4a230bd26ed9717ba4ea3a537fc6692934ebe46838954ea37fa8e85721a3d7e"],
  ["gbrap", 7, 0, 0, 0, 0.25, 256, 3,
    "b6e92e737543166106ab2413a0b09e779a3428d128a6a8d201714f09b84b1716"],
  ["gbrap", 7, 0, 1, 1, 0.25, 768, 3,
    "265c61da91358f9b503c9596463f4d85a1e7ffc9550b910bda5c579b6231aa22"],
  ["gbrap", 7, 0, 2, 0, 0.25, 256, 9,
    "e71b78029eb56a225dc66415a594729c6f7e1747f6d24954596e7b135ad7cb62"],
  ["gbrap", 7, 1, 0, 1, 0.25, 5, 256,
    "0a2550d25faba079d1ef16e08df20ec7146b5f6359e41b7017aaf2b985856b03"],
  ["gbrap", 7, 1, 1, 0, 0.25, 5, 768,
    "20d0548f4dfb0313d4eb5fc9045e71523803647cf8d7fec2c271ddfaf3efb802"],
  ["gbrap", 7, 1, 1, 1, 1, 5, 768,
    "7d0f4dec96a03c740c93063145ca5165af46ccdd200934128fc93a8b8f8a6fd7"],
  ["gbrap", 7, 1, 2, 1, 0.25, 15, 256,
    "c473331437ecf99840775620e329d647ffc52a8eb4f1a546b7320917fc8a7e00"],
  ["gbrap", 15, 0, 0, 0, 0.25, 256, 3,
    "0719e8fe2b6b061b95fd7603c5e4d13f0f655b3f71e8b0da89baed6e65dec9d3"],
  ["gbrap", 15, 0, 1, 0, 1, 1024, 3,
    "b259872d915e5ecd1f3f545693306fe7c524cdfab8721ffd3a5c00a5980cb19e"],
  ["gbrap", 15, 0, 1, 1, 1, 1024, 3,
    "7e15238009a4858846ce595d85102c4eea4545b7525b60ecbb4c760a55455801"],
  ["gbrap", 15, 0, 2, 0, 0.25, 256, 12,
    "c7408895a473eddfb9be4d9e5322d2164e4575ac9957e0deaa62fb4b5352089e"],
  ["gbrap", 15, 1, 1, 1, 1, 5, 1024,
    "cf8d6f6fc25bef5ada644804b36eabdd4f08cd7f0998c543cb1ab6f3bf1423e9"],
  ["gbrap", 15, 1, 2, 1, 0.25, 20, 256,
    "c7cf4e2b22d537118f5bb0a6314ffd1563b35c756e55e2f0a545c2e629caa39d"],
  ["gbrap", 8, 0, 2, 0, 0.25, 256, 3,
    "02f4ae15d5e6548c1a3bdad41fa3b5949ad4ef89c3964be35f5c274b5a22d270"],
  ["gbrap", 8, 1, 0, 0, 0.25, 5, 256,
    "925cf8068a1222d75ae17f99d70d7e4b9e5752e367f176535c1968ae44c64bb6"],
  ["gbrap", 8, 1, 1, 1, 1, 5, 256,
    "f099bc8c1d6b5f702b4a6d2fb99b09a2580e916bb7fd8160b5708bd31c86878e"],
] as const) {
  test(`bundled waveform preserves component layouts and alpha (${format}, c=${components}, m=${mode}, d=${display}, r=${mirror}, b=${background})`, async () => {
    const planes = format === "gbrap" ? 4 : 3;
    const input = Buffer.from(Array.from({ length: 3 * planes * 15 }, (_, index) => {
      const frame = Math.floor(index / (planes * 15));
      const plane = Math.floor(index / 15) % planes;
      const pixel = index % 15;
      return (Math.floor(pixel % 5 / 2) * 41 + Math.floor(pixel / 5) * 17 + plane * 57 + frame * 29) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "5x3", "-framerate", "4", "-i", "/in", "-vf",
          `waveform=filter=lowpass:components=${components}:mode=${mode}:display=${display}:mirror=${mirror}:intensity=0.04:bgopacity=${background}`,
          "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const pixels = width * height;
      assert.equal(output.length, pixels * 4 * 3);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      if (!(components & 8)) {
        for (let frame = 0; frame < 3; frame++) {
          assert.deepEqual(output.subarray((frame * 4 + 3) * pixels, (frame * 4 + 4) * pixels),
            Buffer.alloc(pixels, background === 1 ? 255 : 63));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
