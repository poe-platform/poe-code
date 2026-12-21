import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/chromanr.json" with { type: "json" };

async function run(inputKey: string, filter: string) {
  const [format, size] = inputKey.split(" ");
  const input = Buffer.from(reference.inputs[inputKey as keyof typeof reference.inputs], "hex");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format!,
      "-video_size", size!, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format!, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings contain all three frames, including unchanged Y/alpha.
for (const { input, filter, hex } of reference.cases) {
  it(`matches recorded ${filter} for ${input}`, async () => {
    const result = await run(input, filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), hex);
  });
}

for (const input of Object.keys(reference.inputs)) {
  it(`preserves the null control for ${input}`, async () => {
    const result = await run(input, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), reference.inputs[input as keyof typeof reference.inputs]);
  });
}

for (const option of ["thres=0", "sizew=0", "sizeh=101", "stepw=0", "steph=51", "threy=NaN", "threu=201", "threv=-1", "distance=bad", "unknown=1"]) {
  it(`rejects chromanr ${option} before replacing output`, async () => {
    const result = await run("yuv444p 16x16", `chromanr=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("chromanr:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
