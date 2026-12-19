import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Independent @ffmpeg/core 0.12.10 recordings of 16x12 planar frames at 4 fps.
const input = Buffer.from(Array.from({ length: 768 }, (_, i) =>
  (i * 37 + Math.floor(i / 9) + Math.floor(i / 192) * 47) % 256));

async function run(filter: string, pixelFormat = "yuva444p", pixels = input, format = "rawvideo") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", pixels);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", pixelFormat,
        "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-vsync", "0", "-pix_fmt", pixelFormat, "-f", format, "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, `${filter}: ${stderr}`);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), pixels);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

test("bundled boxblur independently filters YUVA444P luma, chroma and full-resolution alpha", async () => {
  for (const [options, hash] of [
    ["luma_radius=2", "340f74fb4679d3dfe121deab2ef35006fef38db20c530f8c26fcc5fec6333053"],
    ["luma_radius=2:chroma_radius=0", "e0ba2e1b22c1d0c153b73a54a4a7e2458ad5be69bad17ef60ea8b958a5434fe3"],
    ["luma_radius=2:alpha_radius=3", "a09225c5332541e80cb2d229ca3fbe01ea531ebe9a6653ef0aae5055391c54c5"],
    ["luma_radius=2:alpha_power=0", "5ed1a66b04ef50030dab55b6b5f9aa79cdd06ec934b55da9e4d2f02ddf03e22d"],
    ["lr=2:ap=1", "d678eea46e72c0e90b0db63e8a91c1b78bde5eacd09e953b1cbe9bf7c5ecb723"],
    ["lr=2:ap=4", "51bc97603ffc0ac33cd3a026e0548c160463cad981bd876223e867ad2581f0e8"],
    ["1:2:0:0", "453ea7a9cf690d4bec7aa6f45b07bfde7588c59c5fa888eb8f973153c7531211"]
  ]) {
    const output = await run(`boxblur=${options}`);
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash, options);
    if (options === "luma_radius=2:alpha_power=0") assert.deepEqual(output.subarray(576), input.subarray(576));
  }
});

test("bundled boxblur respects YUVA420P chroma dimensions and inherited alpha settings", async () => {
  const pixels = input.subarray(0, 480);
  for (const [options, hash] of [
    ["1:1", "8d3f6bf564d62bae2da509856ca5c94eaa71816b16c584e124bd6509c064d2ef"],
    ["1:2:0:0", "b485c346615eb5799397decd17d5b1c66eda40d852d1fb8d0c0de3e0fe3074d8"]
  ]) {
    const output = await run(`boxblur=${options}`, "yuva420p", pixels);
    assert.equal(output.length, pixels.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash, options);
    if (options === "1:2:0:0") assert.deepEqual(output.subarray(192, 288), pixels.subarray(192, 288));
  }
  const output = await run("boxblur=1:1:ap=0", "yuva420p", pixels);
  assert.deepEqual(output.subarray(288), pixels.subarray(288));
});

test("bundled boxblur preserves YUVA pixels when disabled", async () => {
  for (const [format, size] of [["yuva444p", 768], ["yuva420p", 480]] as const) {
    const pixels = input.subarray(0, size);
    for (const filter of ["null", "boxblur=0:0", "boxblur=1:1:enable=0"]) {
      assert.deepEqual(await run(filter, format, pixels), pixels, `${format}: ${filter}`);
    }
  }
});

test("bundled boxblur preserves YUVA frame timestamps and duration", async () => {
  const output = await run("boxblur=luma_radius=2", "yuva444p", Buffer.concat([input, input]), "framemd5");
  const lines = output.toString().trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/4"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())), [
    ["0", "0", "0", "1", "768", "e4ed34646cfcde4489f7834c274b7fdc"],
    ["0", "1", "1", "1", "768", "e4ed34646cfcde4489f7834c274b7fdc"]
  ]);
});
