import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pixels = Buffer.from("0a0a0a0a141414141e1e1e1e28282828323232323c3c3c3c", "hex");
const input = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-framerate", "2", "-i", "/in"];
const output = ["-map", "0:v", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo"];

async function run(args: string[], options: Parameters<typeof createFfmpegCommand>[0] = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": pixels });
  let stderr = "";
  const metrics: { decodedFrames: number; currentMemoryBytes: number }[] = [];
  const result = await executeWithVolume(createFfmpegCommand({ ...options, onMetrics(stats) {
    metrics.push(stats);
    options.onMetrics?.(stats);
  } }), {
    command: "ffmpeg", args: ["-y", ...args], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, volume, metrics };
}

it("decodes one six-frame raw input once for three independent outputs", async () => {
  const result = await run([...input, ...output, "/a", ...output, "/b", ...output, "/c"], {
    limits: { maxFrames: 6, maxMemoryBytes: 120 }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  for (const path of ["/a", "/b", "/c"]) assert.deepEqual(result.volume.readFileSync(path), pixels);
  assert.deepEqual(result.metrics.map(stats => stats.decodedFrames), [6, 6, 6]);
  assert.deepEqual(result.metrics.map(stats => stats.currentMemoryBytes), [120, 120, 120]);
});

for (const filter of ["negate", "tmix=frames=2", "reverse,trim=start_frame=1,setpts=PTS-STARTPTS"]) {
  it(`keeps ${filter} output pixels and filter state independent`, async () => {
    const expected = await run([...input, ...output, "-vf", filter, "/filtered"]);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const result = await run([...input, ...output, "-vf", filter, "/a", ...output, "/b",
      ...output, "-vf", filter, "/c", ...output, "/d"]);
    assert.equal(result.exitCode, 0, result.stderr);
    for (const path of ["/a", "/c"]) assert.deepEqual(result.volume.readFileSync(path), expected.volume.readFileSync("/filtered"));
    for (const path of ["/b", "/d"]) assert.deepEqual(result.volume.readFileSync(path), pixels);
  });
}

for (const [settings, frames] of [
  [["-video_size", "1x4"], 6],
  [["-pixel_format", "rgba"], 1],
  [["-framerate", "4"], 6],
  [["-skip_initial_bytes", "4"], 5]
] as const) {
  it(`keeps input declarations distinct with ${settings.join(" ")}`, async () => {
    const secondInput = [...input.slice(0, -2), ...settings, "-i", "/in"];
    const expected = await run([...secondInput, ...output, "/expected"]);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const result = await run([...input, ...secondInput, ...output, "/a",
      "-map", "1:v", ...output.slice(2), "/b"], { limits: { maxFrames: 6 + frames } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/a"), pixels);
    assert.deepEqual(result.volume.readFileSync("/b"), expected.volume.readFileSync("/expected"));
    assert.deepEqual(result.metrics.map(stats => stats.decodedFrames), [6 + frames, 6 + frames]);
  });
}

it("keeps stream copy and decoded rawvideo inputs separate", async () => {
  const result = await run([...input, ...output, "-c:v", "copy", "/copy", ...output, "/a",
    ...output, "-c:v", "copy", "/copy2", ...output, "/b"], { limits: { maxFrames: 6 } });
  assert.equal(result.exitCode, 0, result.stderr);
  for (const path of ["/copy", "/a", "/copy2", "/b"]) assert.deepEqual(result.volume.readFileSync(path), pixels);
  assert.deepEqual(result.metrics.map(stats => stats.decodedFrames), [0, 6, 6, 6]);
});

for (const limits of [{ maxFrames: 5 }, { maxMemoryBytes: 119 }, { maxOutputBytes: 23 }]) {
  it(`still enforces ${JSON.stringify(limits)} with repeated outputs`, async () => {
    const result = await run([...input, ...output, "/a", ...output, "/b"], { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!));
  });
}

it("honors cancellation between outputs using the cached input", async () => {
  const controller = new AbortController();
  let completed = 0;
  await assert.rejects(run([...input, ...output, "/a", ...output, "/b"], {
    onMetrics() { completed++; controller.abort(); }
  }, controller.signal), { name: "AbortError" });
  assert.equal(completed, 1);
});
