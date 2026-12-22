import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { delogo } from "./delogo.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./delogo-fixtures.json" with { type: "json" };

async function run(filter: string, input: Buffer, size: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", size,
      "-framerate", "3", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

it("uses the hidden outline by default and accepts positional options", async () => {
  const fixture = fixtures[0]!;
  const result = await run("delogo=3:3:6:5", Buffer.from(fixture.inputHex, "hex"), fixture.size);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from(fixture.cases[0]!.expectedHex, "hex"));
});

for (const options of ["x=0:y=3:w=6:h=5", "x=3:y=3:w=0:h=5", "x=15:y=3:w=6:h=5",
  "x=3:y=3:w=6:h=2147483648", "x=3:y=3:w=6:h=5:show=2", "x=3:y=3:w=6:h=5:unknown=1"]) {
  it(`rejects invalid delogo ${options} without overwriting output`, async () => {
    const result = await run(`delogo=${options}`, Buffer.from(fixtures[0]!.inputHex, "hex"), "16x12");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /delogo/);
    assert.equal(result.output.toString(), "KEEP");
  });
}

const frame: MediaVideoFrame = {
  width: 128, height: 128, data: new Uint8Array(128 * 128 * 4).fill(128),
  ptsSeconds: 0, durationSeconds: 1, keyframe: true
};

for (const limits of [{ maxMemoryBytes: frame.data.byteLength }, { maxPixelsPerFrame: 100 }, { maxFrames: 0 }]) {
  it(`enforces delogo ${Object.keys(limits)[0]} before copying the frame`, async () => {
    await assert.rejects(delogo([frame], "1:1:126:126:1", "gray", new MediaBudgetTracker(limits)),
      { limitName: Object.keys(limits)[0] });
  });
}

it("checks CPU and cancellation during delogo pixel work without changing the input", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel delogo pixels");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  // Entry, recordFrame and copy checks precede the first pixel checkpoint.
  budget.checkCpu = () => { if (++checks === 4) controller.abort(reason); };
  await assert.rejects(delogo([frame], "1:1:126:126:1", "gray", budget, controller.signal),
    error => error === reason);
  assert.equal(checks, 4);
  assert.ok(frame.data.every(value => value === 128));
});

// FFmpeg 7.0.2 recordings: three frames per case, including every exterior pixel.
for (const fixture of fixtures) {
  const input = Buffer.from(fixture.inputHex, "hex");
  it(`preserves the ${fixture.size} null control`, async () => {
    const result = await run("null", input, fixture.size);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, input);
  });
  for (const { filter, expectedHex } of fixture.cases) {
    it(`matches recorded ${fixture.size} ${filter}`, async () => {
      const result = await run(filter, input, fixture.size);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, Buffer.from(expectedHex, "hex"));
    });
  }
}
