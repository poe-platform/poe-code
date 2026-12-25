import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from(Array.from({ length: 16 * 16 * 3 }, (_, i) =>
  (17 * (Math.floor(i / 3) % 16) + 29 * Math.floor(i / 48) + 71 * (i % 3)) % 256));

// FFmpeg 7.0.2: recorded complete RGB24 output, stored once per neutral RGB triplet.
const desaturated = Buffer.from([...Buffer.from(
  "3a4b5c6d7e8fa094a4b6c74153637486576879899b8fa0b1c1d34d5e708045567485" +
  "96a79babbdce485a6a7b4050627390a296a7b8c8445465773b4c5d6d7f9090a2b2c4" +
  "d54f6171824757697a8b9c8fadbfcf4b5c6c7e425364748697a89caccb465668783d" +
  "4e5e708192a396a8b9c952637385495a6b7b8d9e92a3b3c53f506f7f445565778899" +
  "aa9dafc0d04c5c6d3f5061728294a599aabacc465769793e5c6d7e8fa094a4b6c741" +
  "53637486495b79899b8fa0b1c1d34d5e70804556667896a79babbdce485a6a7b4050" +
  "6273849596a7b8c8445465773b4c5d6d7f90a195b2c4d54f6171824757697a8b9c8f" +
  "a1b2cf4b5c6c7e425364748697a89cacbecf", "hex")].flatMap(value => [value, value, value]));

async function run(ppm: boolean, filter: string) {
  const bytes = ppm ? Buffer.concat([Buffer.from("P6\n16 16\n255\n"), input]) : input;
  const volume = Volume.fromJSON({ "/in": bytes });
  const output: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", ...(ppm ? [] : ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x16"]),
      "-i", "/in", "-vf", filter, "-frames:v", "1", "-threads", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(data) { output.push(data); } },
    stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), bytes);
  assert.equal(result.exitCode, 0, stderr);
  return Buffer.concat(output);
}

for (const ppm of [false, true]) {
  it(`negotiates ${ppm ? "PPM" : "raw RGB24"} input for hue desaturation`, async () => {
    assert.deepEqual(await run(ppm, "hue=s=0"), desaturated);
  });

  it(`preserves the ${ppm ? "PPM" : "raw RGB24"} null-filter control`, async () => {
    assert.deepEqual(await run(ppm, "null"), input);
  });
}

it("preserves the explicitly negotiated YUV444 hue control", async () => {
  assert.deepEqual(await run(false, "format=yuv444p,hue=s=0"), desaturated);
});

// Complete RGB24 output hashes recorded with the same FFmpeg 7.0.2 fixture.
for (const [filter, hash] of [
  ["hue=s=0:enable=0", "2e18fcd76ab67ae29968ac0f5fed1e067e51593e9f1609f8bf4e9010b4731993"],
  ["hue", "2e18fcd76ab67ae29968ac0f5fed1e067e51593e9f1609f8bf4e9010b4731993"],
  ["hue=s=0,format=yuv444p,negate=components=y", "18f2da8c8aa85d605b74f8d854356c7c0a9892f7ab60f9df2e90453c56fbfac8"]
] as const) {
  it(`retains negotiated YUV samples through ${filter}`, async () => {
    assert.equal(createHash("sha256").update(await run(false, filter)).digest("hex"), hash);
  });
}
