import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./overlay-partial-reference.json" with { type: "json" };

async function run(args: string[], main: Buffer, upper: Buffer, options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": main, "/desired": upper, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume).catch(error => {
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    throw error;
  });
  assert.deepEqual(volume.readFileSync("/in"), main);
  assert.deepEqual(volume.readFileSync("/desired"), upper);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Three 12x8 YUV420P frames with an opaque 4x2 patch at (6,2),
// recorded with FFmpeg 5.1.4 WASM. Compare every luma and chroma sample.
for (const { name, inputHex, overlayHex, args, expectedHex } of reference) {
  it(`preserves uncovered native YUV samples beside a partial overlay: ${name}`, async () => {
    const result = await run(args, Buffer.from(inputHex, "hex"), Buffer.from(overlayHex, "hex"));
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = Buffer.from(expectedHex, "hex");
    assert.equal(result.output.length, 432);
    for (let frame = 0; frame < 3; frame++) {
      assert.deepEqual(result.output.subarray(frame * 144, (frame + 1) * 144),
        expected.subarray(frame * 144, (frame + 1) * 144), `frame ${frame} native planes`);
    }
  });
}

for (const [position, luma, chroma] of [
  ["7:3", [30, 31, 32, 33, 42, 43, 44, 45], [9, 10]],
  ["-1:3", [24, 25, 36, 37], [6]],
  ["11:7", [82, 83, 94, 95], [23]],
  ["12:0", [], []]
] as const) {
  it(`aligns and clips colored YUV420P planes at ${position}`, async () => {
    const main = Buffer.from(Array.from({ length: 144 }, (_, i) => i));
    const upper = Buffer.from([212, 212, 212, 212, 212, 212, 212, 212, 13, 13, 244, 244]);
    const args = reference[0]!.args.map(arg => arg.startsWith("[0:v]") ? `[0:v][1:v]overlay=${position}[v]` : arg);
    const expected = Buffer.from(main);
    for (const offset of luma) expected[offset] = 212;
    for (const offset of chroma) { expected[96 + offset] = 13; expected[120 + offset] = 244; }
    const result = await run(args, main, upper);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, expected);
  });
}

for (const limits of [{ maxFrames: 6 }, { maxOutputBytes: 431 }, { maxMemoryBytes: 3000 }]) {
  it(`partial YUV overlay preserves output when exceeding ${Object.keys(limits)[0]}`, async () => {
    const { args, inputHex, overlayHex } = reference[0]!;
    const result = await run(args, Buffer.from(inputHex, "hex"), Buffer.from(overlayHex, "hex"), { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!));
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("partial YUV overlay preserves output when cancelled during composition", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel native plane overlay");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (this.getStats().decodedFrames === 7) queueMicrotask(() => controller.abort(reason));
  });
  const { args, inputHex, overlayHex } = reference[0]!;
  await assert.rejects(run(args, Buffer.from(inputHex, "hex"), Buffer.from(overlayHex, "hex"), {}, controller.signal), error => error === reason);
});

it("keeps transparent and translucent overlay blending", async () => {
  const main = Buffer.from([10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255]);
  const upper = Buffer.from([100, 110, 120, 0, 100, 110, 120, 128]);
  const result = await run(["-v", "error", "-y",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "2x2", "-i", "/in",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "2x1", "-i", "/desired",
    "-filter_complex", "[0:v][1:v]overlay=0:0:format=rgb[v]", "-map", "[v]",
    "-pix_fmt", "rgba", "-f", "rawvideo", "/out"], main, upper);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from([10, 20, 30, 255, 55, 65, 75, 255, 10, 20, 30, 255, 10, 20, 30, 255]));
});
