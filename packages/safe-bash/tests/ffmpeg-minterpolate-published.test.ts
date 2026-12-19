import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six 64x64 YUV420P frames at 4 fps, interpolated to 8 fps.
// The upper/lower textures move in opposite directions; each option changes the
// intermediate frames. Hashes cover every output byte, including chroma.
const reference = [
  ["minterpolate=mb_size=8:fps=8:scd=none:search_param=8:me=esa",
    "796c018fb1e77e31526a1523f14c835097756da029d2d3cbdb8ca1d67c41c536"],
  ["minterpolate=mb_size=8:fps=8:mi_mode=mci:scd=none:search_param=8:me=esa",
    "796c018fb1e77e31526a1523f14c835097756da029d2d3cbdb8ca1d67c41c536"],
  ["minterpolate=mb_size=16:fps=8:mi_mode=mci:scd=none:search_param=8:me=esa",
    "aaf9ba5ca3263791129dff9283ab0cb2840c043b28c15819b061dc7d5b032412"],
  ["minterpolate=mc_mode=aobmc:fps=8:mi_mode=mci:scd=none:mb_size=8:search_param=8:me=esa",
    "e77fd22725ea6ee86673fa1c690ff54a17c5cd0941fdad2826ed222d2f72ccd1"],
  ["minterpolate=me=epzs:fps=8:mi_mode=mci:scd=none:mb_size=8:search_param=8",
    "6b016b40ef679f4c3f40c7d11b36205c7f5f61073aedcde3d07296fd5cc79a82"],
  ["minterpolate=me_mode=bidir:fps=8:mi_mode=mci:scd=none:mb_size=8:search_param=8:me=esa",
    "e44d0e6f7a328268c548e94f149088ddb7430c052115560b44cdfd1a33135640"],
  ["minterpolate=search_param=4:fps=8:mi_mode=mci:scd=none:mb_size=8:me=esa",
    "5394312c65b919ec62ff1015c89f95c18a1e181cd3fa28a9ed0947adaf62efde"],
  ["minterpolate=search_param=12:fps=8:mi_mode=mci:scd=none:mb_size=8:me=esa",
    "a795566598c312a09e2024524cfe164e980188960de1e2627f50008f938417fc"],
  ["minterpolate=vsbmc=1:fps=8:mi_mode=mci:scd=none:mb_size=8:search_param=8:me=esa",
    "5f121d1ce08b5cf61f6ba99bc5105bceed9b2255d5b2eef8cb357a73c3b57c2f"],
] as const;

for (const [filter, hash] of reference) {
  test(`bundled ${filter} matches recorded motion-compensated frames`, async () => {
    const frames = Array.from({ length: 6 }, (_, t) => Buffer.concat([
      Buffer.from(Array.from({ length: 4096 }, (_, i) => {
        const x = i % 64, y = Math.floor(i / 64);
        const movedX = ((x - t * (y < 32 ? 3 : -2)) % 64 + 64) % 64;
        return 20 + (movedX * 17 + (y + t % 2) * 23 + Math.floor(x * y / 4)) % 203;
      })),
      Buffer.from(Array.from({ length: 2048 }, (_, i) => i % 2 ? 155 - 3 * t : 100 + 4 * t))
    ]));
    const input = Buffer.concat(frames);
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
        signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
          "-video_size", "64x64", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      // The final interval is buffered at EOF: five originals and four intermediates.
      assert.equal(output.length, 9 * 6144);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      for (let frame = 0; frame < 5; frame++) {
        assert.deepEqual(output.subarray(frame * 2 * 6144, (frame * 2 + 1) * 6144), frames[frame]);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
