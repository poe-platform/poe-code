import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(input: Buffer, filter: string, format = "yuv444p", size = "16x16") {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  return volume.readFileSync("/out") as Buffer;
}

const input = Buffer.from(Array.from({ length: 2304 }, (_, offset) => {
  const i = offset % 256;
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * Math.floor(offset / 768) + 47 * (Math.floor(offset / 256) % 3)) % 256;
}));

// Complete two-frame FFmpeg 7.0.2 reference outputs, including unchanged component planes.
for (const [options, digest] of [
  ["all_mode=difference128", "bbdc4c86ae4d049e277469dc0c00060fd4de2a7cab879335697e0b7ac7e46091"],
  ["all_mode=grainextract", "bbdc4c86ae4d049e277469dc0c00060fd4de2a7cab879335697e0b7ac7e46091"],
  ["all_mode=7", "bbdc4c86ae4d049e277469dc0c00060fd4de2a7cab879335697e0b7ac7e46091"],
  ["c0_mode=difference128", "856d00ab7664bd3eeabc153a3e5727293e76afc52c491ebe123582e1436079a0"],
  ["c0_mode=grainextract", "856d00ab7664bd3eeabc153a3e5727293e76afc52c491ebe123582e1436079a0"],
  ["c2_mode=7", "028a8f96067e12cddc928a45024870941f3afff01e73a2c427d2d83094fb0d7a"]
]) {
  it(`matches native temporal grain extraction for ${options}`, async () => {
    const output = await run(input, `tblend=${options}`);
    assert.equal(output.length, 1536);
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
  });
}

for (const mode of ["difference128", "grainextract", "7"]) {
  it(`accepts timed grain extraction mode ${mode}`, async () => {
    const output = await run(input, `sendcmd=c='0.5 tblend all_mode ${mode}',tblend`);
    const expected = await run(input, "tblend=all_mode=7");
    assert.deepEqual(output.subarray(0, 768), input.subarray(768, 1536));
    assert.deepEqual(output.subarray(768), expected.subarray(768));
  });
}

for (const [format, maximum] of [["gray", 255], ["gray16le", 65535], ["yuv444p10le", 1023]] as const) {
  it(`clips grain extraction to the ${format} range and applies fractional opacity`, async () => {
    const midpoint = (maximum + 1) / 2;
    const encode = (values: number[]) => {
      if (format === "gray") return Buffer.from(values);
      const bytes = Buffer.alloc(values.length * 2);
      values.forEach((value, i) => bytes.writeUInt16LE(value, 2 * i));
      return bytes;
    };
    const first = [0, maximum, 5, 20, 15, 10];
    const second = [maximum, 0, 20, 5, 15, 10];
    const copies = format === "yuv444p10le" ? 3 : 1;
    const source = encode([...Array<number[]>(copies).fill(first).flat(), ...Array<number[]>(copies).fill(second).flat()]);
    for (const [opacity, expected] of [
      [1, [maximum, 0, midpoint + 15, midpoint - 15, midpoint, midpoint]],
      [0.5, [maximum, 0, Math.floor((midpoint + 35) / 2), Math.floor((midpoint - 10) / 2), Math.floor((midpoint + 15) / 2), (midpoint + 10) / 2]]
    ] as const) {
      assert.deepEqual(await run(source, `tblend=all_mode=7:all_opacity=${opacity}`, format, "3x2"),
        encode(Array.from({ length: copies }, () => [...expected]).flat()));
    }
  });
}

it("extracts grain from packed RGB and rounded alpha samples", async () => {
  const source = Buffer.from([50, 30, 212, 255, 120, 180, 60, 128, 80, 140, 190, 32]);
  assert.deepEqual(await run(source, "tblend=all_mode=grainextract", "rgba", "1x1"),
    Buffer.from([198, 255, 0, 2, 88, 88, 255, 31]));
});

it("keeps grain extraction timestamps and disabled current frames", async () => {
  assert.deepEqual(await run(input, "tblend=all_mode=7:enable='eq(n,1)',select='eq(t,0.5)'"),
    input.subarray(1536));
  assert.equal((await run(input, "trim=end_frame=1,tblend=all_mode=grainextract")).length, 0);
});
