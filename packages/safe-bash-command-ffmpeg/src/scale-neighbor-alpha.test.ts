import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/scale-neighbor-alpha.json" with { type: "json" };

const input = Buffer.from(Array.from({ length: 256 }, (_, alpha) => [0, 0, 0, alpha]).flat());
async function run(filter: string, format = "rgba", source = input, options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": source, "/out": "unchanged" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), source);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 output, identical with default CPU flags and -cpuflags 0.
for (const format of ["rgba", "bgra"]) for (const { filter, alphaRows } of references) {
  it(`${filter} matches every recorded packed ${format} alpha byte`, async () => {
    const { result, stderr, output } = await run(filter, format);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from([...Buffer.from(alphaRows.join(""), "hex")].flatMap(alpha => [0, 0, 0, alpha]));
    assert.deepEqual(output, expected);
  });
}

it("unchanged scale dimensions preserve the packed alpha ramp", async () => {
  const { result, stderr, output } = await run("scale=iw:ih:flags=neighbor");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
});

for (const format of ["gbrap", "ya8"]) {
  it(`neighbor enlargement leaves ${format} alpha unchanged`, async () => {
    const alpha = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const source = format === "gbrap" ? Buffer.concat([Buffer.alloc(768), alpha])
      : Buffer.from([...alpha].flatMap(value => [0, value]));
    const { result, stderr, output } = await run("scale=iw*2:ih*2:flags=neighbor", format, source);
    assert.equal(result.exitCode, 0, stderr);
    const scaled = Array.from({ length: 1024 }, (_, i) => Math.floor(i / 64) * 16 + Math.floor(i % 32 / 2));
    const expected = format === "gbrap" ? Buffer.concat([Buffer.alloc(3072), Buffer.from(scaled)])
      : Buffer.from(scaled.flatMap(value => [0, value]));
    assert.deepEqual(output, expected);
  });
}

it("rejects oversized neighbor output without replacing the destination", async () => {
  const { result, stderr, output } = await run("scale=iw*2:ih*2:flags=neighbor", "rgba", input,
    { limits: { maxPixelsPerFrame: 256 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxPixelsPerFrame/);
  assert.equal(output.toString(), "unchanged");
});

it("packed enlargement preserves color channels, including fully transparent pixels", async () => {
  // Upstream FFmpeg also preserves these RGB samples while rounding only alpha.
  const source = Buffer.from(Array.from({ length: 256 }, (_, i) => [i, 255 - i, i % 7, i]).flat());
  const { result, stderr, output } = await run("scale=iw*2:ih*2:flags=neighbor", "rgba", source);
  assert.equal(result.exitCode, 0, stderr);
  const alpha = Buffer.from(references[1]!.alphaRows.join(""), "hex");
  const expected = Buffer.from([...alpha].flatMap((a, i) => {
    const pixel = Math.floor(i / 64) * 16 + Math.floor(i % 32 / 2);
    return [source[pixel * 4]!, source[pixel * 4 + 1]!, source[pixel * 4 + 2]!, a];
  }));
  assert.deepEqual(output, expected);
});
