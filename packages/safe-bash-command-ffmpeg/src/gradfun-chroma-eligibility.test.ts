import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(width: number, height: number, filter: string, maxMemoryBytes?: number,
  signal = new AbortController().signal, graph = false) {
  const input = Buffer.concat([width, width / 2, width / 2].map((planeWidth, plane) =>
    Buffer.from(Array.from({ length: planeWidth * height }, (_, i) =>
      48 + 44 * plane + (3 * Math.floor(i % planeWidth / 4) + 2 * Math.floor(i / planeWidth / 5)) % 48))));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv422p",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
      "-fps_mode", "passthrough", "-pix_fmt", "yuv422p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, input, output: volume.readFileSync("/out") as Buffer };
}

// Complete output hashes and Y/U/V changed-byte counts recorded with FFmpeg 7.0.2.
for (const [width, height, radius, hash, changes] of [
  [64, 14, 8, "5124cf54ee930af1df993dddbf333f22421d8555fbf395eff2562b48e2041a85", [0, 357, 357]],
  [64, 16, 8, "d204557fc7314529a8c8cf7f0ca222231426052c87ec86d11f60ffb6e6b0c9a7", [0, 438, 438]],
  [64, 18, 8, "06f9e538d4fbf76da437b8ecb3f3770f96f682c04161f669805863d366d56c1d", [1014, 479, 479]],
  [64, 30, 16, "3ee961f241bfaae72e33fd45639b3c8e45515579318a9b46b11e31646ce319d1", [0, 895, 895]],
  [64, 32, 16, "3b5290b759c4ef2c2784519295ae12b4051928d3b6d0ae206e10ffbeb64f0798", [0, 947, 947]],
  [64, 34, 16, "f16d55c284c131e159a729d29321d5f10103bcb3339d597ffa64ae547763848e", [1841, 1016, 1016]],
  [96, 14, 8, "ead4fc435229039de983d23307335f2bfd81b508c50d032e258a8d9ab9bbeda6", [0, 523, 523]],
  [96, 16, 8, "fb9f9254d7fd0ac6d2460b893301c24d76b0d5711f992214346ce2ed31d4ea74", [0, 648, 648]],
  [96, 18, 8, "15a5970f27a5657e5740fdf65976929815a4abaac1273328c9992e8c84dc3383", [1525, 705, 705]],
  [96, 30, 16, "89610a351ab1ef893caed9d9e2d7ea8c1c427f774b4726041169f81d957fdca6", [0, 1301, 1301]],
  [96, 32, 16, "e9e907dea703e3df39992dba7420c26560a668bfccddf0ef390599017e69d013", [0, 1403, 1403]],
  [96, 34, 16, "dc34c9207f4731fb80cc275cf577d459482ef1f443edc1b4d53b911d191be98d", [2910, 1480, 1480]]
] as const) {
  it(`filters eligible YUV422P planes at ${width}x${height}, radius ${radius}`, async () => {
    const result = await run(width, height, `gradfun=strength=12:radius=${radius}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, result.input.length);
    assert.equal(createHash("sha256").update(result.output).digest("hex"), hash);
    let offset = 0;
    for (const [plane, size] of [width * height, width * height / 2, width * height / 2].entries()) {
      const input = result.input.subarray(offset, offset + size);
      const output = result.output.subarray(offset, offset + size);
      assert.equal(output.filter((value, i) => value !== input[i]).length, changes[plane], `plane ${plane}`);
      if (changes[plane] === 0) assert.deepEqual(output, input);
      offset += size;
    }
  });
}

it("filters eligible chroma through a complex graph", async () => {
  const result = await run(64, 16, "gradfun=12:8", undefined, undefined, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(createHash("sha256").update(result.output).digest("hex"),
    "d204557fc7314529a8c8cf7f0ca222231426052c87ec86d11f60ffb6e6b0c9a7");
});

it("charges memory for chroma filtering even when luma is bypassed", async () => {
  const maxMemoryBytes = 64 * 16 * 2 + 7000;
  for (const filter of ["null", "gradfun=12:16", "gradfun=12:8:enable=0"]) {
    const result = await run(64, 16, filter, maxMemoryBytes);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, result.input);
  }
  const result = await run(64, 16, "gradfun=12:8", maxMemoryBytes);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxMemoryBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

it("honors cancellation with eligible chroma and bypassed luma", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel chroma filtering");
  const cancellation = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(run(8192, 16, "gradfun=12:8", undefined, controller.signal), error => error === reason);
  } finally { clearImmediate(cancellation); }
});
