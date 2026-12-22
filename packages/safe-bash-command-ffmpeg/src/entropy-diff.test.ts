import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/entropy-diff.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: repeat each compact plane pattern to recover the exact input.
async function run(fixture: typeof cases[number], format: string, filter: string, options?: FfmpegCommandsOptions) {
  const size = fixture.width * fixture.height;
  const input = Buffer.concat(fixture.patterns.map(hex => Buffer.alloc(size).fill(Buffer.from(hex, "hex"))));
  assert.equal(createHash("sha256").update(input).digest("hex"), fixture.sha256);
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", `${fixture.width}x${fixture.height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, input, output: volume.readFileSync("/out") };
}

for (const format of ["yuv444p", "gbrp"]) {
  for (const fixture of cases) {
    for (const mode of ["diff", "1"]) {
      it(`matches recorded ${format} entropy diff mode=${mode} at ${fixture.width}x${fixture.height}`, async () => {
        const { result, stderr, input, output } = await run(fixture, format, `entropy=mode=${mode},metadata=print`);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(output, input);
        // FFmpeg labels physical GBR planes B/R/G, despite their G/B/R sample order.
        const expected = fixture.metadata.map(line => format === "gbrp"
          ? line.replace(".Y=", ".B=").replace(".U=", ".R=").replace(".V=", ".G=") : line);
        assert.deepEqual(stderr.trimEnd().split("\n").filter(line => line.startsWith("lavfi.")), expected);
        assert.deepEqual(stderr.split("\n").filter(line => line.startsWith("frame:")), [
          "frame:0    pts:0       pts_time:0", "frame:1    pts:1       pts_time:0.25",
          "frame:2    pts:2       pts_time:0.5", "frame:3    pts:3       pts_time:0.75"
        ]);
      });
    }
  }
  it(`preserves the ${format} null control`, async () => {
    const { result, stderr, input, output } = await run(cases[0]!, format, "null");
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  });
  it(`bounds ${format} diagnostic output before replacing the destination`, async () => {
    const { result, stderr, output } = await run(cases[0]!, format, "entropy=mode=diff,metadata=print", { limits: { maxOutputBytes: 1024 } });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("maxOutputBytes"), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}
