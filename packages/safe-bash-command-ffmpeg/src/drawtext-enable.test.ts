import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(enable?: string, frames = 1, prefix = "") {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(frames * 64 * 48 * 3) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 4 * 1024 * 1024, maxFrames: 4,
    maxPixelsPerFrame: 4096, maxInputBytes: 2 * 1024 * 1024,
    maxOutputBytes: 65536, maxDurationSeconds: 4
  } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x48",
      "-framerate", "1", "-i", "/in", "-vf",
      `${prefix}drawtext=text=Hello:fontsize=12:fontcolor=white:y=8${enable === undefined ? "" : `:enable='${enable}'`}`,
      "-frames:v", String(frames), "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

it("passes a black frame through drawtext unchanged when enable is zero", async () => {
  const { result, stderr, volume } = await render("0");
  assert.equal(result.exitCode, 0, stderr);
  assert.ok((volume.readFileSync("/out") as Buffer).equals(volume.readFileSync("/in") as Buffer));
});

it("gates drawtext using the current frame timestamp after setpts", async () => {
  const control = await render();
  assert.equal(control.result.exitCode, 0, control.stderr);
  const drawn = control.volume.readFileSync("/out") as Buffer;
  assert.equal(drawn.length, 64 * 48 * 3);
  assert.ok(drawn.some(byte => byte !== 0));
  const { result, stderr, volume } = await render("between(t,2,2)", 3, "setpts=PTS+1/TB,");
  assert.equal(result.exitCode, 0, stderr);
  const black = Buffer.alloc(64 * 48 * 3);
  assert.ok((volume.readFileSync("/out") as Buffer).equals(Buffer.concat([black, drawn, black])));
});

for (const enable of ["0.49", "NAN", "abs(0/0)"]) {
  it(`disables drawtext for enable=${enable}`, async () => {
    const { result, stderr, volume } = await render(enable);
    assert.equal(result.exitCode, 0, stderr);
    assert.ok((volume.readFileSync("/out") as Buffer).equals(volume.readFileSync("/in") as Buffer));
  });
}

it("retains drawtext timeline registers through both evaluations of each frame", async () => {
  const control = await render("eq(n,1)", 3);
  assert.equal(control.result.exitCode, 0, control.stderr);
  const { result, stderr, volume } = await render("eq(st(0,ld(0)+1),4)", 3);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), control.volume.readFileSync("/out"));
});

it("rejects an invalid drawtext enable expression before writing output", async () => {
  const { result, stderr, volume } = await render("missing_variable");
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("drawtext enable"), stderr);
  assert.ok(!volume.existsSync("/out"));
});
