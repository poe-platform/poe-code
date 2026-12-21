import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/sab-chroma.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Four-frame FFmpeg 7.0.2 recordings; aliases have identical recorded output.
for (const { width, height, input, outputs } of fixtures) {
  it(`matches independent sab luma/chroma controls at ${width}x${height}`, async () => {
    const source = inflateSync(Buffer.from(input, "base64"));
    let baseline: Buffer | undefined;
    const size = width * height;
    for (const [index, fixture] of outputs.entries()) {
      const result = await run(source, width, height, fixture.filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.length, 12 * size);
      assert.equal(createHash("sha256").update(result.output).digest("hex"), fixture.sha256, fixture.filter);
      if (index === 0) baseline = result.output;
      const changes = [0, 0, 0];
      for (let plane = 0; plane < 12; plane++) {
        const start = plane * size;
        assert.equal(createHash("sha256").update(result.output.subarray(start, start + size)).digest("hex"), fixture.planes[plane], `plane ${plane}`);
        for (let i = start; i < start + size; i++) if (result.output[i] !== source[i]) changes[plane % 3]!++;
        if ((index >= 4 && plane % 3 === 0) || (index >= 1 && index <= 3 && plane % 3 !== 0)) {
          assert.deepEqual(result.output.subarray(start, start + size), baseline!.subarray(start, start + size), `unchanged plane ${plane}`);
        }
      }
      assert.deepEqual(changes, fixture.changes);
    }
  });
}

it("accepts long names, positional values, and inherited chroma controls", async () => {
  const fixture = fixtures[0]!;
  const source = inflateSync(Buffer.from(fixture.input, "base64"));
  const names: Record<string, string> = { lr: "luma_radius", lpfr: "luma_pre_filter_radius", ls: "luma_strength",
    cr: "chroma_radius", cpfr: "chroma_pre_filter_radius", cs: "chroma_strength" };
  for (const entry of fixture.outputs) {
    const options = entry.filter.slice(4).split(":").map(option => {
      const [key, value] = option.split("=");
      return `${names[key!]}=${value}`;
    }).join(":");
    const result = await run(source, fixture.width, fixture.height, `sab=${options}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(createHash("sha256").update(result.output).digest("hex"), entry.sha256);
  }
  for (const options of ["1:1:8:1:1:8", "ls=8", "ls=8:cr=-0.5:cpfr=0:cs=0"]) {
    const result = await run(source, fixture.width, fixture.height, `sab=${options}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(createHash("sha256").update(result.output).digest("hex"), fixture.outputs[0]!.sha256);
  }
});

for (const filter of ["null", "sab=enable=0"]) {
  it(`preserves all planes for ${filter}`, async () => {
    const fixture = fixtures[0]!;
    const source = inflateSync(Buffer.from(fixture.input, "base64"));
    const result = await run(source, fixture.width, fixture.height, filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, source);
  });
}

for (const options of ["lr=0", "lr=5", "lpfr=3", "ls=101", "cr=-1", "cpfr=3", "cs=101", "cs=nan", "unknown=1"]) {
  it(`rejects invalid sab ${options} before replacing output`, async () => {
    const result = await run(Buffer.alloc(48, 64), 4, 4, `sab=${options}`);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /sab/);
    assert.equal(result.output.toString(), "KEEP");
  });
}
