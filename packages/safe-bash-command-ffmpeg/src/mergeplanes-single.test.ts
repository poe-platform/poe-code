import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 outputs, two frames at each size.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mergeplanes-single.json.gz", import.meta.url))).toString()) as
  { size: string; input: string; expected: string }[];
const filter = "mergeplanes=format=yuv444p:map0s=0:map0p=2:map1s=0:map1p=0:map2s=0:map2p=1";

async function run(input: string, size: string, expression: string, graph = true) {
  const volume = Volume.fromJSON({ "/0": Buffer.from(input, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", size,
      "-framerate", "4", "-i", "/0",
      ...(graph ? ["-filter_complex", `[0:v]${expression}[v]`, "-map", "[v]"] : ["-vf", expression]),
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/0"), Buffer.from(input, "hex"));
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const { size, input, expected } of cases) {
  it(`matches both recorded mergeplanes frames at ${size}`, async () => {
    const result = await run(input, size, filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.output.toString("hex"), expected);
  });
  it(`preserves the ${size} null control`, async () => {
    const result = await run(input, size, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), input);
  });
}

it("supports the same plane routing in a simple filter chain", async () => {
  const { size, input, expected } = cases[0]!;
  const result = await run(input, size, filter, false);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), expected);
});

for (const option of ["map0s=1", "map0s=4", "map1s=-1", "map2s=1.5", "map0p=3", "map1p=-1", "map2p=1.5", "map0p=NaN", "format=yuv420p", "unknown=1"]) {
  it(`rejects unsupported mergeplanes ${option} before replacing output`, async () => {
    const { size, input } = cases[0]!;
    const result = await run(input, size, `${filter}:${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("mergeplanes:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
