import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 WASM output; the 16-bit inverse multiplication is unchanged in 7.0.2.
const input = Buffer.from("290055008f00d7002d019101030283021103ad0357040f05d505a9068b077b087909850a9f0bc70cfd0d410f9310f3116113dd146716ff17a519591b1b1deb1ec920b522af24b726cd28f12a232d632fb1310d347736ef38753b093eab405b431946e548bf4ba74e9d51a154b357d35a015e3d618764df67456bb96e3b72cb75", "hex");
const selectedPlanes = [
  [0, input.toString("hex")],
  [1, "290035658f00d7002d01a69f03028302110304ba57040f05d5050cc98b077b087909c2d29f0bc70cfd0d8ed99310f311611393de6716ff17a5196fe21b1deb1ec9207ee5af24b726cd28fbe7232d632fb1310aea7736ef38753bc6ebab405b43194641edbf4ba74e9d5188eeb357d35a015ea6ef8764df67456ba1f03b72cb75"],
  [2, "2900550044aad7002d01910109cd83021103ad039fdb0f05d505a906b2e37b087909850ad4e8c70cfd0d410f62ecf3116113dd14feeeff17a519591bfdf0eb1ec920b52290f2b726cd28f12ad7f3632fb1310d34e5f4ef38753b093ec8f55b431946e54889f6a74e9d51a15430f7d35a015e3d61c1f7df67456bb96e40f8cb75"],
  [4, "d13055008f00d700d6779101030283022d9bad0357040f050cb0a9068b077b08c9bd850a9f0bc70c81c7410f9310f311bdcedd146716ff1755d4591b1b1deb1ec9d8b522af24b7266adcf12a232d632f6edf0d347736ef38fae1093eab405b4327e4e548bf4ba74e08e6a154b357d35aade73d618764df6720e9b96e3b72cb75"],
  [8, input.toString("hex")],
  [15, "d130356544aad700d677a69f09cd83022d9b04ba9fdb0f050cb00cc9b2e37b08c9bdc2d2d4e8c70c81c78ed962ecf311bdce93defeeeff1755d46fe2fdf0eb1ec9d87ee590f2b7266adcfbe7d7f3632f6edf0aeae5f4ef38fae1c6ebc8f55b4327e441ed89f6a74e08e688ee30f7d35aade7a6efc1f7df6720e9a1f040f8cb75"],
] as const;

for (const graph of [false, true]) {
  test(`bundled ffmpeg unpremultiplies RGBA64LE with ${graph ? "filter_complex" : "vf"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      for (const [filter, expected] of [
        ["null", input.toString("hex")],
        ...selectedPlanes.map(([planes, hex]) => [`unpremultiply=inplace=1:planes=${planes}`, hex]),
        ["unpremultiply=inplace=1:enable=0", input.toString("hex")]
      ]) {
        const filters = graph ? `-filter_complex "[0:v]${filter}[out]" -map "[out]"` : `-vf "${filter}"`;
        const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format rgba64le -video_size 4x4 -framerate 1 -i /in ${filters} -pix_fmt rgba64le -bitexact -f rawvideo /out`);
        assert.equal(result.exitCode, 0, `${filter}: ${result.stderr}`);
        assert.equal(result.stderr, "", filter);
        assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected, filter);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("bundled ffmpeg preserves zero/full alpha and clips 16-bit unpremultiply", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    // Zero/full alpha copy RGB; alpha=1 clips nonzero samples; half alpha truncates.
    const source = Buffer.from("34126745ab89000001000101feffffff00000100ffff01000020004000600080", "hex");
    await writeFuseFile(fs, "/in", source);
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format rgba64le -video_size 2x2 -framerate 1 -i /in -vf unpremultiply=inplace=1 -pix_fmt rgba64le -bitexact -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"),
      "34126745ab89000001000101feffffff0000ffffffff0100ff3fff7fffbf0080");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), source);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
