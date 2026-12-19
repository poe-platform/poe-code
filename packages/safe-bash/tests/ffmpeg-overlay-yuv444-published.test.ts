import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-yuv444.json" with { type: "json" };

// FFmpeg 5.1.4 WASM recordings. Ramp RGBA stores only its gray channel;
// constant/repeating planes and the red/blue pair are expanded in memory.
for (const shape of ["ramp", "stripes"] as const) {
  for (const coverage of ["transparent", "offscreen"] as const) {
    test(`bundled YUV444 overlay converts ${shape} through working planes with ${coverage} foreground`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const main = shape === "ramp"
        ? Buffer.from(Array.from({ length: 256 }, (_, value) => [value, value, value, 255]).flat())
        : Buffer.from("ff0000ff0000ffff".repeat(128), "hex");
      const upper = Buffer.from((coverage === "transparent" ? "00000000" : "000000ff").repeat(8), "hex");
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/overlay", upper);
      const rawInput = (format: string, size: string, file: string) =>
        ["-f", "rawvideo", "-pixel_format", format, "-video_size", size, "-framerate", "4", "-i", file];
      const inputs = [...rawInput("rgba", "16x16", "/in"), ...rawInput("rgba", "4x2", "/overlay")];
      const graph = (format: string) => ["-filter_complex",
        `[0:v][1:v]overlay=format=${format}${coverage === "offscreen" ? ":x=16" : ""}[out]`, "-map", "[out]"];
      async function run(args: string[], format: string, output: string) {
        let stderr = "";
        let reserved = 0;
        let peak = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y", ...args, "-vsync", "0", "-pix_fmt", format, "-f", "rawvideo", output],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.ok(peak > 0);
        assert.equal(reserved, 0);
        return Buffer.from(await readFuseFile(fs, output));
      }
      const direct = await run([...inputs, ...graph("yuv444")], "rgba", "/direct");
      const planes = await run([...inputs, ...graph("yuv444")], "yuva444p", "/planes");
      const staged = await run(rawInput("yuva444p", "16x16", "/planes"), "rgba", "/staged");
      const recorded = reference[shape];
      const expected = shape === "ramp"
        ? Buffer.from(Array.from(Buffer.from(recorded.rgba, "hex"), gray => [gray, gray, gray, 255]).flat())
        : Buffer.from(recorded.rgba.repeat(128), "hex");
      assert.deepEqual(planes, Buffer.concat(recorded.planes.map(hex => Buffer.from(hex.repeat(512 / hex.length), "hex"))));
      assert.deepEqual(direct, expected);
      assert.deepEqual(staged, expected);
      if (shape === "ramp") {
        assert.equal(new Set(direct.filter((_, i) => i % 4 === 0)).size, 220);
        assert.equal(direct.filter((value, i) => value !== main[i]).length, 108);
      }
      assert.deepEqual(await run([...inputs, ...graph("rgb")], "rgba", "/rgb"), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/overlay")), upper);
    });
  }
}

test("bundled YUV444 overlay retains alpha and odd positions on the four-frame timeline", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const main = Buffer.from("64646440".repeat(8 * 6 * 4), "hex");
  const upper = Buffer.from("c8c8c880".repeat(4 * 2), "hex");
  await writeFuseFile(fs, "/in", main);
  await writeFuseFile(fs, "/overlay", upper);
  let stderr = "";
  const stdout: Uint8Array[] = [];
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-y",
      "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6", "-framerate", "4", "-i", "/in",
      "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x2", "-framerate", "4", "-i", "/overlay",
      "-filter_complex", "[0:v][1:v]overlay=format=yuv444:x=t*4+1:y=1,split[pixels][timing]",
      "-map", "[pixels]", "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-f", "rawvideo", "/planes",
      "-map", "[timing]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "framehash", "pipe:1"],
    stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  // Limited-range luma 102/188 and alpha 64/129 blend to luma 171, alpha 161.
  // Chroma stays neutral. The one-frame secondary repeats on each main PTS.
  const expected = Buffer.concat(Array.from({ length: 4 }, (_, frame) => {
    const planes = Buffer.concat([Buffer.alloc(48, 102), Buffer.alloc(96, 128), Buffer.alloc(48, 64)]);
    for (let y = 1; y < 3; y++) {
      for (let x = frame + 1; x < frame + 5; x++) {
        planes[y * 8 + x] = 171;
        planes[144 + y * 8 + x] = 161;
      }
    }
    return planes;
  }));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/planes")), expected);
  const timing = Buffer.concat(stdout).toString().trim().split("\n");
  assert.ok(timing.includes("#tb 0: 1/4"));
  assert.deepEqual(timing.filter(line => !line.startsWith("#")).map(line =>
    line.split(",").slice(0, 5).map(value => Number(value.trim()))),
  [0, 1, 2, 3].map(index => [0, index, index, 1, 192]));
  const hashes = timing.filter(line => !line.startsWith("#")).map(line => line.split(",")[5]!.trim());
  assert.deepEqual(hashes, [0, 1, 2, 3].map(frame => {
    const rgba = Buffer.from("64646440".repeat(48), "hex");
    for (let y = 1; y < 3; y++) {
      for (let x = frame + 1; x < frame + 5; x++) rgba.set([180, 180, 180, 161], (y * 8 + x) * 4);
    }
    return createHash("sha256").update(rgba).digest("hex");
  }));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/overlay")), upper);
});
