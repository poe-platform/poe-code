import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=exclusion.
const blended = inflateSync(Buffer.from("eJyN1O1KAkEUBuCriAhRQgxJJEnCUDIMi8SSTMpM0sx0tTQ/VtvNdT9mrtdzER331877py5gZ87z7jsn2baEXtkcv63FrEyZnv16tFtdyNXLYfjhW5qNWNT1PgtU+PTcwRldjj2nf/iykovq7tGrJea3lO7ab8ebii6sdnLvfil/mvGI442LlB+67sc5XYw8Rzt4/pHLWijRWkn9bifVWb+f0M1MrDupnTtdrlqJkC2+riinOd7ogs4/XHcYfTKl8RiJN/nL+71k2+qfUmkq7G6abufC4jFtMS3RaZ8vu6SzAY8ZeTSk+RSNNUz5/RDmMbUcXX0Ju5ehMl/GYzLyhk7ebTG5pixfNg4NkBdG3hp5GvL2kWcjr4e8GPIc5HWRF0eeg7wO8hKhGk/8fLBfN6RR5zHdYZ6KjNSydD0RPGZbIC+LvDryBPIyyGsgz0NeGnlN5HnISyGvhTwXecm/y622kM9TW8jnqS3k89QW8nlqC7lNagu5TWoLOW61hRy38pu2cSu/aRt30OHHHXT4cQcfqR938JH6cQcfqR933kQeIW+KPAN5hLwZ8pbII+TpyFsgj5C3QJ6OPGUHbduk7KBtm2a4Qwq4QyTukArukGINeXnkCeRVkVdAnkReBXlF5Enk/aPcv2Xpc9o=", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=exclusion", -1], ["all_mode=10", -1], ["c0_mode=exclusion", 0], ["c2_mode=10", 2]] as const) {
  test(`bundled tblend applies adjacent-frame exclusion with ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", `tblend=${mode}`,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(input.subarray(768));
    for (let frame = 0; frame < 2; frame++) {
      for (let component = 0; component < 3; component++) {
        if (plane !== -1 && component !== plane) continue;
        const start = frame * 768 + component * 256;
        blended.copy(expected, start, start, start + 256);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.equal(reserved, 0);
  });
}
