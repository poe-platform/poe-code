import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function convert(input: Uint8Array, inputFormat: string, outputFormat: string, filter: string, size = "8x6") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("untouched"));
    let stderr = "";
    let reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", inputFormat,
        "-video_size", size, "-i", "/in", "-vf", filter, "-pix_fmt", outputFormat, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(peak > 0, "conversion reserves caller memory");
    assert.equal(reserved, 0, "conversion releases caller memory");
    return { ...result, stderr, bytes: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

const input = Uint8Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216);
for (const options of ["in_color_matrix=bt709:out_color_matrix=bt709",
  "in_color_matrix=bt601:out_color_matrix=smpte170m", "in_color_matrix=auto:out_color_matrix=bt470"]) {
  it(`preserves native YUV samples for ${options}`, async () => {
    const result = await convert(input, "yuv420p", "yuv420p", `scale=${options}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.bytes, Buffer.from(input));
  });
}

it("negotiates unspecified matrices independently and preserves conversion direction", async () => {
  // FFmpeg 7+ negotiates unspecified rawvideo output as BT.601. The 5.1.4
  // input-only identity control predates that negotiation and checks admission only.
  const converted = [];
  for (const [option, explicit] of [
    ["in_color_matrix=bt709", "in_color_matrix=bt709:out_color_matrix=bt601"],
    ["out_color_matrix=bt709", "in_color_matrix=bt601:out_color_matrix=bt709"]
  ]) {
    const result = await convert(input, "yuv420p", "yuv420p", `scale=${option}`);
    const reference = await convert(input, "yuv420p", "yuv420p", `scale=${explicit}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(reference.exitCode, 0, reference.stderr);
    assert.equal(result.bytes.length, input.length);
    assert.deepEqual(result.bytes, reference.bytes);
    assert.notDeepEqual(result.bytes, Buffer.from(input));
    converted.push(result.bytes);
  }
  assert.notDeepEqual(converted[0], converted[1]);
});

// Uniform limited-range YUV and RGB controls avoid chroma resampling differences.
for (const [matrix, rgb, yuv] of [
  ["bt601", [213, 66, 0], [81, 90, 240]],
  ["bt709", [227, 74, 0], [63, 102, 240]],
  ["bt2020", [219, 64, 0], [74, 97, 240]]
] as const) {
  it(`uses ${matrix} on the input side when resizing to RGB`, async () => {
    const source = Uint8Array.from([...Array(4).fill(100), ...Array(4).fill(60), ...Array(4).fill(200)]);
    const result = await convert(source, "yuv444p", "rgb24", `scale=4:4:flags=neighbor:in_color_matrix=${matrix}`, "2x2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.bytes.length, 48);
    for (let i = 0; i < result.bytes.length; i++) assert.ok(Math.abs(result.bytes[i]! - rgb[i % 3]!) <= 2, `${i}: ${result.bytes[i]}`);
  });
  it(`uses ${matrix} on the output side when resizing RGB to YUV`, async () => {
    const source = Uint8Array.from(Array.from({ length: 4 }, () => [255, 0, 0]).flat());
    const result = await convert(source, "rgb24", "yuv444p", `scale=4:4:flags=neighbor:out_color_matrix=${matrix}`, "2x2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.bytes.length, 48);
    for (let i = 0; i < result.bytes.length; i++) assert.ok(Math.abs(result.bytes[i]! - yuv[Math.floor(i / 16)]!) <= 1, `${i}: ${result.bytes[i]}`);
  });
}

for (const option of ["in_color_matrix=bogus", "out_color_matrix=bogus", "in_color_matrix=", "out_color_matrix=auto"]) {
  it(`rejects ${option} without replacing output`, async () => {
    const result = await convert(input, "yuv420p", "yuv420p", `scale=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("color_matrix"), result.stderr);
    assert.equal(result.bytes.toString(), "untouched");
  });
}
