import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const gray = Buffer.from([19, 32, 48, 61, 77, 90, 106, 119, 66, 79, 95, 108, 124, 137, 153, 166]);
const highDepth = Buffer.alloc(96);
for (let i = 0; i < 48; i++) highDepth.writeUInt16LE((i * 67 + 19) % 1024, i * 2);

async function run(input: Buffer, pixelFormat: string, filter: string, format = "rawvideo", graph = false) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
    maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
  } }), {
    args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
      "-s", "2x4", "-r", "5", "-i", "/in", ...(graph
        ? ["-filter_complex", filter, "-map", "[out]"] : ["-vf", filter]),
      "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

for (const [pixelFormat, input, sampleBytes, planes] of [
  ["gray", gray, 1, 1], ["yuv444p10le", highDepth, 2, 3]
] as const) {
  it(`copy preserves every ${pixelFormat} storage byte`, async () => {
    const { result, stderr, output } = await run(input, pixelFormat, "copy");
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  });

  // Recorded FFmpeg writable edge rows, distinct from shared input rows.
  for (const [order, target, rows] of [
    ["bff", "tff", [1, 2, 3, 2]], ["tff", "bff", [1, 0, 1, 2]]
  ] as const) {
    it(`copy makes ${pixelFormat} frames writable before fieldorder=${target}`, async () => {
      const { result, stderr, output } = await run(input, pixelFormat, `copy,setfield=${order},fieldorder=${target}`);
      assert.equal(result.exitCode, 0, stderr);
      const stride = 2 * sampleBytes;
      const expected = Buffer.concat([0, 1].flatMap(frame => Array.from({ length: planes }, (_, plane) =>
        Buffer.concat(rows.map(row => {
          const start = (frame * planes * 4 + plane * 4 + row) * stride;
          return input.subarray(start, start + stride);
        })))));
      assert.deepEqual(output, expected);
    });
  }
}

it("copy detaches a split branch without changing its sibling", async () => {
  const { result, stderr, output } = await run(gray, "gray",
    "[0:v]split=2[a][b];[a]copy,setfield=bff,fieldorder=tff[c];[c][b]hstack=inputs=2[out]", "rawvideo", true);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([0, 8].flatMap(offset => [1, 2, 3, 2].flatMap((source, row) => [
    gray.subarray(offset + source * 2, offset + source * 2 + 2),
    gray.subarray(offset + row * 2, offset + row * 2 + 2)
  ]))));
});

it("copy retains metadata, interlace flags, dimensions and timestamps", async () => {
  const filter = "setpts=PTS+2,metadata=mode=add:key=kept:value=yes,setfield=tff,copy,metadata=mode=select:key=kept:value=yes,select=eq(interlace_type\\,TOPFIRST)";
  const actual = await run(highDepth, "yuv444p10le", filter, "framecrc");
  const expected = await run(highDepth, "yuv444p10le", "setpts=PTS+2", "framecrc");
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.equal(expected.result.exitCode, 0, expected.stderr);
  assert.deepEqual(actual.output, expected.output);
  assert.ok(actual.output!.toString().includes("#dimensions 0: 2x4"));
});

it("copy charges independent storage against the media memory limit", async () => {
  const { result, stderr } = await run(highDepth, "yuv444p10le", Array(200).fill("copy").join(","));
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("maxMemoryBytes"), stderr);
});
