import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "./index.js";

const input = readFileSync(new URL("./fixtures/mp4-ast/h264-b-frames.mp4", import.meta.url));

async function drawbox(filter: string, pixelFormat?: "yuv420p" | "rgba", source: Buffer = input) {
  const volume = Volume.fromJSON({});
  const inputPath = source === input ? "/input.mp4" : "/input.png";
  const outputPath = pixelFormat ? "/output.raw" : "/output.png";
  volume.writeFileSync(inputPath, source);
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-i", inputPath, "-vf", filter, "-frames:v", "1",
      ...(pixelFormat ? ["-pix_fmt", pixelFormat, "-f", "rawvideo"] : []), outputPath],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  return volume.readFileSync(outputPath) as Buffer;
}

// FFmpeg 9.0.2, first frame of the checked-in YUV420 H.264 clip.
it("blends translucent drawbox in the source YUV planes", async () => {
  const output = decodeImage(await drawbox("drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill"));
  assert.deepEqual(Array.from(output.data.slice((10 * 64 + 15) * 4, (10 * 64 + 15) * 4 + 4)), [255, 42, 31, 255]);
});

// FFmpeg n9.0.2-39-g7adfbe40dc-20261031, original YUV420 planes.
for (const [filter, digest] of [
  ["null", "237fecffe96f53bd805cd140f1726b2133a3d7384a7ea66cc6c85acdedb43a23"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill", "113faa42258f6580db7fd2c5fae95193dc26d3eb81419ecd95e01ed32ee360df"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@1:t=fill", "d05959671edcbe16861b336d60344a4931611a2de52cba45b77029fb93a0d2e1"],
  ["drawbox=x=11:y=5:w=19:h=15:color=blue@0.3:t=2", "e90baea2aa63186ebc390aaeb7a7fdcd913733a271f96a52adc385c744115ff7"],
  ["drawbox=x=-3:y=-1:w=20:h=15:color=green@0.7:t=3", "0cb7c327b057c2d3543ddf626e68d967bfda5b30cd8b2950c0bf1e611adb9633"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill:replace=1", "113faa42258f6580db7fd2c5fae95193dc26d3eb81419ecd95e01ed32ee360df"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill,negate", "baf8f2f1efafe41cdfd2dc0c682027f0101ad97e62252c67c361d8ce64261233"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill,drawbox=x=15:y=7:w=8:h=9:color=blue@0.5:t=1", "68930e8f8a97a7d428bb284e19046370b614865545d66db24b52fafd69abf9c6"],
] as const) {
  it(`matches recorded FFmpeg YUV planes for ${filter}`, async () => {
    // The deterministic codec uses AArch64 RGBA rounding, which differs from x86
    // even for the unfiltered clip. Compare the filter's original planes instead.
    const output = await drawbox(filter, "yuv420p");
    assert.equal(output.length, 64 * 48 * 3 / 2);
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
  });
}

it("matches recorded FFmpeg RGBA drawbox with identical decoded input", async () => {
  // Share PNG input so the RGBA filter comparison is independent of CPU-specific
  // YUV conversion. The H.264-to-PNG path remains covered by the golden above.
  const source = await drawbox("null");
  const filter = "format=rgba,drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill";
  const output = await drawbox(filter, "rgba", source);
  // Same pinned reference, with RGBA input to avoid CPU-specific YUV rounding.
  assert.equal(output.length, 12288);
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "f6c5a8dd2a386026af491294442cfd836476ea7760b12cff8e83133a87b4c8eb");
});

// FFmpeg n9.0.2-61-gd59078794d linuxarm64-gpl-9.0, raw RGBA output.
// Archive SHA-256: beed6cce0226be087e78c691c15ec91e48f78ab2ca6aca0a017365ad9b19eb92.
// The portable codec uses AArch64 YUV conversion rounding on every platform.
for (const [filter, digest] of [
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill", "70b24f15efa6083c60058523a56e6757e760ebb67734afe7f03c16d84fee8035"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@1:t=fill", "1f062bff5880d6a1ddbe4076b24c990771a0e3bde51327bd59bc23a316ce4216"],
  ["drawbox=x=11:y=5:w=19:h=15:color=blue@0.3:t=2", "2092bc1bc5e666ded2bf22646e29376153da863f95fa4effd058412a4f401128"],
  ["drawbox=x=-3:y=-1:w=20:h=15:color=green@0.7:t=3", "2431219ae9ca098d0a47eef80e3bf81d4624f1bbb23e34eb8007ccdc6ed9885e"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill:replace=1", "70b24f15efa6083c60058523a56e6757e760ebb67734afe7f03c16d84fee8035"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill,negate", "af169708a0d5aeec89d59ba68f77161090e6d2ce4923aab8bb190483ff9021ab"],
  ["drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill,drawbox=x=15:y=7:w=8:h=9:color=blue@0.5:t=1", "e1bd499df3b29b72dd21dd36c7b0b34c85dfeb1c8720f4e1b6115692b0aaa7c4"],
  ["format=rgba,drawbox=x=10:y=5:w=20:h=15:color=red@0.5:t=fill", "f6c5a8dd2a386026af491294442cfd836476ea7760b12cff8e83133a87b4c8eb"]
] as const) {
  it(`matches native AArch64 FFmpeg pixels for ${filter}`, async () => {
    const output = decodeImage(await drawbox(filter));
    assert.equal(output.data.length, 64 * 48 * 4);
    assert.equal(createHash("sha256").update(output.data).digest("hex"), digest);
  });
}
