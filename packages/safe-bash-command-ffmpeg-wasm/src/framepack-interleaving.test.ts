import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 5.1.4 hashes, independently verified against the 7.0.2
// plane layout. Subsampled column chroma repeats floor((left + right) / 2).
const cases = [
  {
    format: "yuv444p",
    mode: "lines",
    hashes: [
      "da28d08d114066c452e48d7b0a7ec377bf43f9bdaff3412d3c85938ee99290f2",
      "b7b6d822ce71ad7a6b82d712381614857fd7b5d161d0a4a0f1fb7a4af858181e",
      "427de0b0ef1456ed226e9d4f5d23da1ac8b4a12e3294385235bb3cae3e5ae2a7",
      "9949b12e8aaf920045b5fd8809e73a337c2a22ec4f23deb2b9ee6972b2629503"
    ]
  },
  {
    format: "yuv444p",
    mode: "columns",
    hashes: [
      "091274b298e9752cebda1a39c2f4cc0b97167f36afdb3698b9f581baaccaa634",
      "c3bece6ac73a58ddf0888958b429c1488446dc237e4704971182138e33ab7a13",
      "fd66748732f3cc56a7ee9e79aa03321fcb37a3a8a85b33db94c80e8030b1cc1e",
      "ef34a852bb379e639b22372ca9a8261c98b8514358ccc4a23c27a36dda65c664"
    ]
  },
  {
    format: "yuv420p",
    mode: "lines",
    hashes: [
      "c7eb7fc4f5a1aff997cc455ea1c8f9c76f3e283ccaaf717f71d5a1482f3accad",
      "e99ddddc80bd5a97e976ab1fd567d0845d323cf32be5bb9a7193c848cb6d0c49",
      "9ece5fd645c5ea37e2949b1fa44cc8daed9d06a6f991456191dbd1646438730b",
      "37a3d5ccf2e31e5f6d2946251e8ce2ce19c864522fb6d0afaaa72a8585a6f607"
    ]
  },
  {
    format: "yuv420p",
    mode: "columns",
    hashes: [
      "b3908a8ba39dee79bf0f3c6556d5204ba8f7c8300ecd26ffbb6e3a16290a1654",
      "c92584e8ee91fe3f55f53aecf7d9457f5e6dfb53fbb61857db222dc0fcdd7812",
      "d7e765eb6e678c77449c02ca7f21569e0657b07f08df64f66efe7c750aee9ca3",
      "e825990c6f0f5a4499758267cc9f8fb5f77fe9655cdd6a0186306c12c350b116"
    ]
  }
] as const;

for (const { format, mode, hashes } of cases) {
  const inputs = mode === "columns" && format === "yuv420p"
    ? [[mode, 4, 4], ["7", 4, 4], [mode, 1, 1], [mode, 2, 4], [mode, 4, 2]] as const
    : [[mode, 4, 4], [mode === "lines" ? "6" : "7", 4, 4]] as const;
  for (const [layout, leftCount, rightCount] of inputs) {
    it(`framepack=${layout} preserves ${format} planes and timing (${leftCount}/${rightCount} inputs)`, async () => {
      const fs = createMemoryFuseFileSystem();
      let diagnostic = "";
      try {
        for (const [side, path] of ["/left", "/right"].entries()) {
          const frames = Array.from({ length: side === 0 ? leftCount : rightCount }, (_, frame) => Buffer.concat(
            Array.from({ length: 3 }, (_, plane) => Buffer.from(
              Array.from({ length: format === "yuv444p" || plane === 0 ? 48 : 12 },
                (_, sample) => (side * 103 + frame * 29 + plane * 67 + sample * 17 + 3) % 256)
            ))
          ));
          await writeFuseFile(fs, path, Buffer.concat(frames));
        }
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y",
            ...["/left", "/right"].flatMap(path => ["-f", "rawvideo", "-pixel_format", format,
              "-video_size", "8x6", "-framerate", "4", "-i", path]),
            "-filter_complex", `[0:v][1:v]framepack=format=${layout}[v]`, "-map", "[v]",
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "framehash", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
          stdout: { async write() {} },
          stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(diagnostic, "");
        const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/4"));
        assert.ok(lines.includes(`#dimensions 0: ${mode === "lines" ? "8x12" : "16x6"}`));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
          hashes.slice(0, Math.min(leftCount, rightCount)).map((hash, frame) => ["0", String(frame), String(frame), "1", format === "yuv444p" ? "288" : "144", hash]));
      } finally {
        await fs.destroy();
      }
    });
  }
}
