import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Input from the FFmpeg 5.1.4 Wasm recording. Expected bytes use FFmpeg n8.0.1
// vf_premultiply.c: (color * alpha + 32768) >> 16. This version no longer adds
// alpha bit 1, so selected samples can be one below the older recording.
// One 4x4 RGBA64LE frame, including low bytes that an 8-bit intermediate would lose.
const input = Buffer.from(
  "290055008f00d7002d019101030283021103ad0357040f05d505a9068b077b087909850a9f0bc70cfd0d410f9310f3116113dd146716ff17a519591b1b1deb1ec920b522af24b726cd28f12a232d632fb1310d347736ef38753b093eab405b431946e548bf4ba74e9d51a154b357d35a015e3d618764df67456bb96e3b72cb75", "hex");
const premultiplied = Buffer.from(
  "000000000000d70003000400050083021000130016000f053100380040007b08790086009400c70cfb0012012901f311d101f5011a02ff1719034e038403eb1ef50440058c05b7268d07f3075b08632f0d0b930b1d0cef38a50f521004115b43891565164617a74ef41c061e1d1fd35a24267427ca28df675c31f2329034cb75", "hex");

for (const planes of [0, 1, 2, 4, 8, 15]) {
  test(`bundled premultiply preserves RGBA64LE depth and untouched channels with planes=${planes}`, async () => {
    const expected = Buffer.from(input);
    // FFmpeg plane bits select G, B, R, A, while the packed input stores R, G, B, A.
    // Alpha is always copied; selected color words come from the expected output.
    for (let pixel = 0; pixel < 16; pixel++) {
      for (const [channel, bit] of [4, 1, 2].entries()) {
        if (planes & bit) {
          const offset = pixel * 8 + channel * 2;
          premultiplied.copy(expected, offset, offset, offset + 2);
        }
      }
    }
    assert.deepEqual(await run(`premultiply=inplace=1:planes=${planes}`), expected);
  });
}

for (const graph of [false, true]) {
  test(`bundled RGBA64LE null control preserves every sample through ${graph ? "filter_complex" : "vf"}`, async () => {
    assert.deepEqual(await run("null", graph), input);
  });
}

test("bundled filter_complex routes RGBA64LE premultiply without reducing sample depth", async () => {
  assert.deepEqual(await run("premultiply=inplace=1:planes=15", true), premultiplied);
});

async function run(filter: string, graph = false): Promise<Buffer> {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba64le", "-video_size", "4x4",
        "-framerate", "1", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
        "-pix_fmt", "rgba64le", "-bitexact", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, `${filter}: ${stderr}`);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}
