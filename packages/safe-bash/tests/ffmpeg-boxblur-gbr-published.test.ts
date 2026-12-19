import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Independent @ffmpeg/core 0.12.10 recordings: one textured 16x12 frame,
// stored in G, B, R, A order. Chroma settings govern B/R; alpha is independent.
const input = Buffer.from(Array.from({ length: 768 }, (_, i) =>
  (i * 37 + Math.floor(i / 9) + Math.floor(i / 192) * 47) % 256));
const cases = [
  ["gbrap", "boxblur=luma_radius=2", "340f74fb4679d3dfe121deab2ef35006fef38db20c530f8c26fcc5fec6333053"],
  ["gbrap", "boxblur=luma_radius=0", "fff9a8c56338e1568ed40a4784af2f632bd76321cf0cf88a5a9b4b31db980b4b"],
  ["gbrap", "boxblur=luma_radius=3", "ea2a1be2b949df7e36c784488a2c207b5b80342a807463cc0eccf307007fee1e"],
  ["gbrap", "boxblur=lr=0", "fff9a8c56338e1568ed40a4784af2f632bd76321cf0cf88a5a9b4b31db980b4b"],
  ["gbrap", "boxblur=lr=3", "ea2a1be2b949df7e36c784488a2c207b5b80342a807463cc0eccf307007fee1e"],
  ["gbrap", "boxblur=luma_radius=2:luma_power=0", "fff9a8c56338e1568ed40a4784af2f632bd76321cf0cf88a5a9b4b31db980b4b"],
  ["gbrap", "boxblur=luma_radius=2:luma_power=1", "b9772e915c3a67d979dd87232ed071c25add3ca4b00198c40d5b9fa1c8ac5714"],
  ["gbrap", "boxblur=luma_radius=2:luma_power=4", "74cc734698d36dd72a561c724231ae529aa5d42138e7278b62c3098ae930c8c2"],
  ["gbrap", "boxblur=luma_radius=2:lp=0", "fff9a8c56338e1568ed40a4784af2f632bd76321cf0cf88a5a9b4b31db980b4b"],
  ["gbrap", "boxblur=luma_radius=2:lp=1", "b9772e915c3a67d979dd87232ed071c25add3ca4b00198c40d5b9fa1c8ac5714"],
  ["gbrap", "boxblur=luma_radius=2:lp=4", "74cc734698d36dd72a561c724231ae529aa5d42138e7278b62c3098ae930c8c2"],
  ["gbrap", "boxblur=luma_radius=2:chroma_radius=0", "e0ba2e1b22c1d0c153b73a54a4a7e2458ad5be69bad17ef60ea8b958a5434fe3"],
  ["gbrap", "boxblur=luma_radius=2:chroma_radius=3", "fc446aab344fb7608a5e301870116d69870ad6f5ed06286f1689b540aeea7cf1"],
  ["gbrap", "boxblur=luma_radius=2:cr=0", "e0ba2e1b22c1d0c153b73a54a4a7e2458ad5be69bad17ef60ea8b958a5434fe3"],
  ["gbrap", "boxblur=luma_radius=2:cr=3", "fc446aab344fb7608a5e301870116d69870ad6f5ed06286f1689b540aeea7cf1"],
  ["gbrap", "boxblur=luma_radius=2:chroma_power=0", "e0ba2e1b22c1d0c153b73a54a4a7e2458ad5be69bad17ef60ea8b958a5434fe3"],
  ["gbrap", "boxblur=luma_radius=2:chroma_power=1", "0c1af0792087b6323d914056b89841feb0f00f36d99c21f06f6a8d2c5dfcc6c4"],
  ["gbrap", "boxblur=luma_radius=2:chroma_power=4", "f56bf0566482efac34706b0943689b57216821c460eea967c833980bafcd16a3"],
  ["gbrap", "boxblur=luma_radius=2:cp=0", "e0ba2e1b22c1d0c153b73a54a4a7e2458ad5be69bad17ef60ea8b958a5434fe3"],
  ["gbrap", "boxblur=luma_radius=2:cp=1", "0c1af0792087b6323d914056b89841feb0f00f36d99c21f06f6a8d2c5dfcc6c4"],
  ["gbrap", "boxblur=luma_radius=2:cp=4", "f56bf0566482efac34706b0943689b57216821c460eea967c833980bafcd16a3"],
  ["gbrap", "boxblur=luma_radius=2:alpha_radius=0", "5ed1a66b04ef50030dab55b6b5f9aa79cdd06ec934b55da9e4d2f02ddf03e22d"],
  ["gbrap", "boxblur=luma_radius=2:alpha_radius=3", "a09225c5332541e80cb2d229ca3fbe01ea531ebe9a6653ef0aae5055391c54c5"],
  ["gbrap", "boxblur=luma_radius=2:ar=0", "5ed1a66b04ef50030dab55b6b5f9aa79cdd06ec934b55da9e4d2f02ddf03e22d"],
  ["gbrap", "boxblur=luma_radius=2:ar=3", "a09225c5332541e80cb2d229ca3fbe01ea531ebe9a6653ef0aae5055391c54c5"],
  ["gbrap", "boxblur=luma_radius=2:alpha_power=0", "5ed1a66b04ef50030dab55b6b5f9aa79cdd06ec934b55da9e4d2f02ddf03e22d"],
  ["gbrap", "boxblur=luma_radius=2:alpha_power=1", "d678eea46e72c0e90b0db63e8a91c1b78bde5eacd09e953b1cbe9bf7c5ecb723"],
  ["gbrap", "boxblur=luma_radius=2:alpha_power=4", "51bc97603ffc0ac33cd3a026e0548c160463cad981bd876223e867ad2581f0e8"],
  ["gbrap", "boxblur=luma_radius=2:ap=0", "5ed1a66b04ef50030dab55b6b5f9aa79cdd06ec934b55da9e4d2f02ddf03e22d"],
  ["gbrap", "boxblur=luma_radius=2:ap=1", "d678eea46e72c0e90b0db63e8a91c1b78bde5eacd09e953b1cbe9bf7c5ecb723"],
  ["gbrap", "boxblur=luma_radius=2:ap=4", "51bc97603ffc0ac33cd3a026e0548c160463cad981bd876223e867ad2581f0e8"],
  ["gbrp", "boxblur=1:1", "65154ec288d56662e06cbd001495b9367065988c80fbc13da67ae395dbccaad3"],
  ["gbrp", "boxblur=0:0", "fb77187e9e572445b4ea099ce16348ece72cda8fe1882e6656c0c46ebb074478"],
  ["gbrp", "boxblur=1:2:0:0", "6185a20b0a6f56cb8142e53f0d78ddbd91c11c2dfd29d7ea508cb68fdf73bc54"],
  ["gbrap", "boxblur=1:1", "ee13a6d075a7510b78ec99f05b6ba02a4b83e9d96d6ae8f7bcd837bcec7447b9"],
  ["gbrap", "boxblur=0:0", "fff9a8c56338e1568ed40a4784af2f632bd76321cf0cf88a5a9b4b31db980b4b"],
  ["gbrap", "boxblur=1:2:0:0", "453ea7a9cf690d4bec7aa6f45b07bfde7588c59c5fa888eb8f973153c7531211"]
] as const;

async function run(pixelFormat: string, filter: string, pixels: Buffer, format = "rawvideo") {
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
    assert.equal(result.exitCode, 0, `${pixelFormat} ${filter}: ${stderr}`);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), pixels);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

for (const pixelFormat of ["gbrp", "gbrap"]) {
  test(`bundled boxblur matches native ${pixelFormat} plane settings, inheritance and bypass`, async () => {
    const pixels = input.subarray(0, pixelFormat === "gbrp" ? 576 : 768);
    assert.deepEqual(await run(pixelFormat, "null", pixels), pixels);
    for (const [format, filter, hash] of cases) {
      if (format !== pixelFormat) continue;
      const output = await run(format, filter, pixels);
      assert.equal(output.length, pixels.length, filter);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash, filter);
    }
  });
}

test("bundled boxblur filters alpha when all color radii are zero", async () => {
  const output = await run("gbrap", "boxblur=lr=0:ar=2:ap=2", input);
  assert.deepEqual(output.subarray(0, 576), input.subarray(0, 576));
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "6de8b35fb8cd52fd8089dae344e83cf3233585869fe4f635ac0d44a32774af66");
});

for (const [pixelFormat, size, original, blurred] of [
  ["gbrp", 576, "8c64a8d9c482136a0a50cc5653ef06dd", "42933381810f033fcce5465fa2e2ce5a"],
  ["gbrap", 768, "310b9b2112616a754e051edd9cc02358", "e4ed34646cfcde4489f7834c274b7fdc"]
] as const) {
  test(`bundled boxblur preserves ${pixelFormat} timestamps, duration and disabled frames`, async () => {
    const pixels = input.subarray(0, size);
    const output = await run(pixelFormat, "boxblur=lr=2:enable='eq(t,0.25)'",
      Buffer.concat([pixels, pixels, pixels]), "framemd5");
    const lines = output.toString().trim().split("\n");
    assert.ok(lines.includes("#tb 0: 1/4"));
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())), [
      ["0", "0", "0", "1", String(size), original],
      ["0", "1", "1", "1", String(size), blurred],
      ["0", "2", "2", "1", String(size), original]
    ]);
  });
}
