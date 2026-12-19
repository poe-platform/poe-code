import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

function fixture(format: string, width: number, height: number) {
  const chroma = format === "yuva420p" ? Math.ceil(width / 2) * Math.ceil(height / 2) : width * height;
  const sizes = [width * height, chroma, chroma, width * height];
  const input = Buffer.concat(Array.from({ length: 3 }, (_, frame) => sizes.map((size, plane) =>
    Buffer.from(Array.from({ length: size }, (_, i) => (i * 73 + plane * 47 + frame * 91 + 7) % 256)))).flat());
  return { input, sizes };
}

async function run(input: Buffer, format: string, width: number, height: number, filter: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// Recorded from the independent FFmpeg n7.0.2 vf_median.c / median_template.c
// oracle: replicated borders, binary32 percentile rank, and one radius pair
// clipped to all selected plane sizes. Hashes cover three distinct full frames.
for (const [format, width, height, options, expected] of [
  ["yuva420p", 5, 3, "radius=1:radiusV=0:planes=1:percentile=0.5", "894a3af6604064af03c648f5e13a14e219b3d27cba3c6e684ade97744ee49e96"],
  ["yuva420p", 5, 3, "radius=1:radiusV=0:planes=2:percentile=0.5", "e714898fb9be1a302b92303d6a846c2e3e754dc78ede940cf7ac098835a78b71"],
  ["yuva420p", 5, 3, "radius=1:radiusV=0:planes=4:percentile=0.5", "3a12b082c07d763253ed0afc1dfd64f32975ea6fb4eb0150aeb83fd642888275"],
  ["yuva420p", 5, 3, "radius=1:radiusV=0:planes=8:percentile=0.5", "38f77bf6a8e3a9fabb2e5a842d2deca6bc3448f842ce667bf563e81b00519165"],
  ["yuva420p", 5, 3, "radius=1:radiusV=0:planes=15:percentile=0.5", "ed94e1ea7e85366ae17a4e64161a8189bdf2a7ff107d6977ca10c078de77f398"],
  ["yuva420p", 7, 5, "radius=2:radiusV=0:planes=8:percentile=0.5", "2257bf1e113e4332dfbba89315cb32e4250c65a22cbe97284ba219d9091d88c1"],
  ["yuva420p", 7, 5, "radius=2:radiusV=0:planes=15:percentile=0.5", "d4d7932291825530b864bff3b53e483ddb33cb8b9f6149ce02391f3e4c1a7eee"],
  ["yuva420p", 7, 5, "radius=2:radiusV=1:planes=8:percentile=1", "7d5e634812fff8942e33972afd670e51682ed01e044b2ff3a3ef4a0ea40bf957"],
  ["yuva420p", 7, 5, "radius=2:radiusV=1:planes=15:percentile=0", "0790024e811683459c921180a36413dacde697596d49630886a3f181385f6601"],
  ["yuva444p", 5, 3, "radius=1:radiusV=0:planes=1:percentile=0.5", "dd352db495bfbeebb580a06d4d15205f12be38b84d747bdf4463dfd676e8f5aa"],
  ["yuva444p", 5, 3, "radius=1:radiusV=0:planes=2:percentile=0.5", "fc631a2a0e0f2816f4b5d21b8bee82fcdbd5a80b325214b2c253bbdc27d4690b"],
  ["yuva444p", 5, 3, "radius=1:radiusV=0:planes=4:percentile=0.5", "5ed97636411f6f2718667a3709560b72a70b88a2dae2330b3e50285e6189bb52"],
  ["yuva444p", 5, 3, "radius=1:radiusV=0:planes=8:percentile=0.5", "67d5bfee4ba387fcf48e83a12cf8cb0969426d64bb47c6e9dbd8ad9aaaa41b28"],
  ["yuva444p", 5, 3, "radius=1:radiusV=0:planes=15:percentile=0.5", "755bd8926bfd85925dc4eb6ff6e44e1ce8c4e08f9e5e7b6e5768ace84cdf1028"],
  ["yuva444p", 7, 5, "radius=2:radiusV=0:planes=8:percentile=0.5", "e2cb03fbbc80f810196c2643f002bc6bae9143a052cff6b47f69ae0bbab1ff28"],
  ["yuva444p", 7, 5, "radius=2:radiusV=0:planes=15:percentile=0.5", "7dd6749f54abcc2118de12fdc26e59434168eeef1e6b9397b1a363aa6a91308b"],
  ["yuva444p", 7, 5, "radius=2:radiusV=1:planes=8:percentile=1", "0f1e9d6a8c13db7210a8d50e922d4ec093028bca10e142a9fbf72b1ab1ad7e42"],
  ["yuva444p", 7, 5, "radius=2:radiusV=1:planes=15:percentile=0", "809d143815cc8159219d4389981cb3dd4ddc5b4d4a54e80f06bda3a9adf133c0"]
] as const) {
  test(`bundled median preserves native ${format} ${width}x${height} with ${options}`, async () => {
    const { input, sizes } = fixture(format, width, height);
    const output = await run(input, format, width, height, `median=${options}`);
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
    const mask = Number(options.split(":").find(value => value.startsWith("planes="))!.slice(7));
    const frameSize = sizes.reduce((sum, size) => sum + size, 0);
    for (let frame = 0; frame < 3; frame++) {
      let offset = frame * frameSize;
      for (const [plane, size] of sizes.entries()) {
        if (!(mask & (1 << plane))) {
          assert.deepEqual(output.subarray(offset, offset + size), input.subarray(offset, offset + size));
        }
        offset += size;
      }
    }
  });
}

for (const format of ["yuva420p", "yuva444p"]) {
  test(`bundled median preserves all ${format} bytes when disabled`, async () => {
    const { input } = fixture(format, 5, 3);
    for (const filter of ["null", "median=planes=0", "median=enable=0"]) {
      assert.deepEqual(await run(input, format, 5, 3, filter), input, filter);
    }
  });
}
