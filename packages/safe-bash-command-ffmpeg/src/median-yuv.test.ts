import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

function fixture(format: string): Buffer {
  const chromaWidth = format === "yuv444p" ? 8 : 4;
  const chromaHeight = format === "yuv420p" ? 3 : 6;
  return Buffer.from([0, 1, 2].flatMap(plane => {
    const width = plane ? chromaWidth : 8;
    const height = plane ? chromaHeight : 6;
    return Array.from({ length: width * height }, (_, index) => {
      const x = index % width, y = Math.floor(index / width);
      return x === 0 && y === 0 ? 245 : x === 3 && y === 2 ? 4 : (x * 37 + y * 29 + x * y * 3 + plane * 53) % 251;
    });
  }));
}

async function run(format: string, filter: string, input = fixture(format), size = "8x6") {
  const volume = Volume.fromJSON({ "/in.raw": input });
  const chunks: Buffer[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-hide_banner", "-nostats", "-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", size, "-framerate", "4", "-i", "/in.raw", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "pipe:1"],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(),
    stdout: { async write(data: Uint8Array) { chunks.push(Buffer.from(data)); } },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  return Buffer.concat(chunks);
}

// Complete raw-output SHA-256 references from native FFmpeg 7.0.2, including borders.
for (const [format, hashes] of [
  ["yuv444p", ["5aa060966604f23a33d13b52af5796e96637ceaefb183bd157298c3988df3e79", "d529f5b95cc92d5c43e96c4418677dfa5e81a3d05821fb86e99f7c36ba4aa0fd", "b2182ef81b53a243644d3d00c8da394931246b984765e60f1e7307fe7b666bdd"]],
  ["yuv422p", ["4e03a5328104457d0ab0eaccc20be6a4cdf972c751a7ca7e339143d527eab193", "42f480ffe27d3e802ed3acdc5001bd1b43fd79e4aca05ad72829a5508fa5427d", "b704def6d1d3e3c8008aa37fccaf592f11471d1331e47504873d9593688b3358"]],
  ["yuv420p", ["af728004bc227f4bf7e9d3b625609dd4c0a035e16a7b38e138c3f165ad05c308", "5775e539dcaa8019a80e0f2140a814d4b6d3397666432609cc256e4030b426ee", "c53e42d4ccbd3208544e460ae96f069ab3d8e6295f5130382701369f89a78fc3"]]
] as const) {
  it(`preserves ${format} control and disabled planes`, async () => {
    for (const filter of ["null", "median=planes=0", "median=planes=8", "median=enable=0"]) {
      assert.deepEqual(await run(format, filter), fixture(format));
    }
  });

  for (const [index, filter] of ["median=planes=2", "median=planes=5", "median=radius=2:planes=2:radiusV=1:percentile=0.75"].entries()) {
    it(`matches native ${filter} on ${format} and preserves unselected planes`, async () => {
      const input = fixture(format);
      const output = await run(format, filter);
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hashes[index]);
      const chromaSize = (input.length - 48) / 2;
      const boundaries = [0, 48, 48 + chromaSize, input.length];
      for (let plane = 0; plane < 3; plane++) {
        if (index === 1 ? plane !== 1 : plane === 1) continue;
        assert.deepEqual(output.subarray(boundaries[plane], boundaries[plane + 1]), input.subarray(boundaries[plane], boundaries[plane + 1]));
      }
    });
  }
}

it("applies the YUV plane mask only on enabled frames", async () => {
  const input = fixture("yuv444p");
  const filtered = await run("yuv444p", "median=planes=2");
  const output = await run("yuv444p", "median=planes=2:enable=gte(n\\,1)", Buffer.concat([input, input]));
  assert.deepEqual(output, Buffer.concat([input, filtered]));
});

// Recorded from the FFmpeg 7.0.2 median reference: three distinct frames,
// replicated borders, and one radius pair shared by every selected plane.
for (const [format, width, height, radius, radiusV, hashes] of [
  ["yuv420p", 5, 3, 1, 0, [
    "fcdfa9a2a4a769c335250e0efd879f5b7505ccc557d6c740fb7a328af82dab09",
    "83d392470a53b55a737a3e21488cadfd349b0a18b3a0539307449d3b47bb2510",
    "871ece23d1e9f0ef0bbbf4c852e5caef3059560e18fdda083c25c009ad1632f0",
    "32056ebe746581098dccf759f408fa5044053eba033ee870bc22fa79cf1954c9",
    "5697d6bd95ac603a8db619545f02f17d6f6bcd0c48410610e8704339e8c4358f",
    "a24b38fc4b1340fd9c8caf367afc00a0a251fb322e1274951788422e04429ed1"
  ]],
  ["yuv422p", 5, 3, 2, 0, [
    "0bffba80b34fce1e5c681d37c14693c6e3c791c03f934ed5f85efb72fa5bfef5",
    "aba76549279c42af75a1848a2915aadacacd301f2e64008e11cebcd9b8f90fd4",
    "c19856e09b0e7f5862241f13a7cd6e793ccb9642cc0174502a597b9b0c6d688d",
    "ccf9315c21527325d357cce7948ba8ca1d627018191a1c9dff8a018ed5beea77",
    "9d9d1d8d948593ff0c210e5a40d9f5f13358c9458b76bc7bdf0efe88956b07b0",
    "0148cf1275fe27719c8bad56019496fd2fecedf0b48fca0b17b2c60acd76caab"
  ]],
  ["yuv420p", 7, 5, 2, 1, [
    "4d41f1f55d4aa57bd85f51bd2eb3411c0e2d768a4c84c0acecb699f40f329b07",
    "0cbb59eafb0c4a6ecbacc157c200dba31e6c2ae0a82e682619d721aa17761b74",
    "4bfa7e943e8bb0a167176a7e551daf645a9f4d99208180f62494330daac74cd7",
    "a10a9cb3d57e334db405952f468813397e33958af043568f9ad384bea3809f45",
    "1ff6af670d153f13c8e9eb17f71a1e663a518488fa39112c2eb57b1823d477ca",
    "a0b63aded07a40df1714f778c52f719b2b5f379b1c3f97c5075512ba594d6a17"
  ]],
  ["yuv422p", 7, 5, 2, 0, [
    "ae4a02f4716b5922013bff592d8c0b9d72d0bdf08fc01c8bbb99aef801dd71dc",
    "a793b2151f0456164644c6aaef1ac46666294a991ef7a77cbe2f7687b959b505",
    "661f4e2b343cb90a3c0466773b4051938688be7d84ce4ad58f4c413327c69943",
    "2fb8e3d2256fe300d346511394e87122e7a9668d829c4e724db607d584ea4dd4",
    "131b0e53c45479ca516a5de44b9531eb98617c61943ec16ddd080e7e97b510a7",
    "cbfc681cb11f21b2b901a2632804ced0dd10babea83c9537380de1b868cd4e63"
  ]]
] as const) {
  const input = Buffer.from([0, 1, 2].flatMap(frame => [0, 1, 2].flatMap(plane => {
    const planeWidth = plane ? Math.ceil(width / 2) : width;
    const planeHeight = plane && format === "yuv420p" ? Math.ceil(height / 2) : height;
    return Array.from({ length: planeWidth * planeHeight }, (_, i) => (i * 73 + plane * 47 + frame * 91 + 7) % 256);
  })));
  const size = `${width}x${height}`;
  it(`preserves the odd-sized ${format} ${size} raw control`, async () => {
    assert.deepEqual(await run(format, "null", input, size), input);
  });
  for (const [maskIndex, planes] of [15, 1].entries()) {
    for (const [percentileIndex, percentile] of [0, 0.5, 1].entries()) {
      const filter = `median=radius=${radius}:radiusV=${radiusV}:planes=${planes}:percentile=${percentile}`;
      it(`shares only selected ${format} ${size} plane constraints for ${filter}`, async () => {
        const output = await run(format, filter, input, size);
        assert.equal(output.length, input.length);
        assert.equal(createHash("sha256").update(output).digest("hex"), hashes[maskIndex * 3 + percentileIndex]);
      });
    }
  }
}
