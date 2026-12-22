import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./overlay-eof-reference.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: 12 main frames, 4 secondary frames, both at 4 fps.
// Passing EOF keeps the last eight main frames without the secondary picture.
async function run(option: string, options?: FfmpegCommandsOptions) {
  const main = Buffer.from(reference.inputHex, "hex");
  const secondary = Buffer.from(reference.secondHex, "hex");
  const volume = Volume.fromJSON({ "/in": main, "/in2": secondary, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: [...reference.args.map(arg => arg.replace("repeatlast=0", option)), "-y"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume).catch(error => {
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    throw error;
  });
  assert.deepEqual(volume.readFileSync("/in"), main);
  assert.deepEqual(volume.readFileSync("/in2"), secondary);
  return { result, stderr, volume };
}

for (const [option, expected] of [
  ["repeatlast=0", reference.passExpected],
  ["eof_action=endall", reference.endExpected],
  ["repeatlast=0:eof_action=endall", reference.passExpected],
  ["eof_action=endall:repeatlast=0", reference.passExpected],
  ["repeatlast=0:eof_action=endall:shortest=1", reference.endExpected],
  ["repeatlast=0:eof_action=pass:shortest=1", reference.endExpected]
] as const) {
  it(`overlay applies framesync EOF precedence: ${option}`, async () => {
    const { result, stderr, volume } = await run(option);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), expected);
  });
}

it("overlay checks CPU while passing through frames after secondary EOF", async t => {
  const checkCpu = MediaBudgetTracker.prototype.checkCpu;
  let checksAfterComposition = 0;
  t.mock.method(MediaBudgetTracker.prototype, "checkCpu", function (this: MediaBudgetTracker) {
    checkCpu.call(this);
    // Sixteen input frames and four composited output frames precede passthrough.
    if (this.getStats().decodedFrames === 20 && ++checksAfterComposition === 2) {
      throw new Error("passthrough CPU limit");
    }
  });
  const { result, stderr, volume } = await run("repeatlast=0:eof_action=endall");
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("passthrough CPU limit"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

it("overlay bounds memory when repeatlast disables endall", async () => {
  const { result, stderr, volume } = await run("repeatlast=0:eof_action=endall", { limits: { maxMemoryBytes: 1 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxMemoryBytes"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
