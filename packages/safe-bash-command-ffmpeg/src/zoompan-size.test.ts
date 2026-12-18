import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { zoompan } from "./zoompan.js";

const pixel = new Uint8Array([12, 34, 56, 255]);
const frame: MediaVideoFrame = {
  width: 1, height: 1, data: pixel, ptsSeconds: 0, durationSeconds: 1, keyframe: true
};

for (const [size, dimensions] of [
  ["qqvga", [160, 120]], ["160x120", [160, 120]],
  ["qvga", [320, 240]], ["hd720", [1280, 720]]
] as const) {
  it(`resolves zoompan size ${size} before allocating pixels`, async t => {
    const budget = new MediaBudgetTracker();
    const stop = new Error("stop at frame admission");
    const record = t.mock.method(budget, "recordFrame", () => { throw stop; });
    const allocate = t.mock.method(budget, "allocateMemory");
    await assert.rejects(zoompan([frame], `s=${size}:d=1`, 1, budget), error => error === stop);
    assert.deepEqual(record.mock.calls.map(call => call.arguments), [dimensions]);
    assert.equal(allocate.mock.callCount(), 0);
  });
}

for (const size of ["unknown", "QQVGA", "2147483647x2147483647"]) {
  it(`rejects invalid zoompan size ${size} before admission`, async t => {
    const budget = new MediaBudgetTracker();
    const record = t.mock.method(budget, "recordFrame");
    await assert.rejects(zoompan([frame], `s=${size}:d=1`, 1, budget), /zoompan: invalid output size/);
    assert.equal(record.mock.callCount(), 0);
  });
}

it("rejects an over-budget zoompan alias before crop or output allocation", async t => {
  const budget = new MediaBudgetTracker({ maxPixelsPerFrame: 160 * 120 - 1 });
  const allocate = t.mock.method(budget, "allocateMemory");
  const crop = t.mock.method(pixel, "subarray");
  await assert.rejects(zoompan([frame], "s=qqvga:d=1", 1, budget), /maxPixelsPerFrame/);
  assert.equal(allocate.mock.callCount(), 0);
  assert.equal(crop.mock.callCount(), 0);
});

for (const maxPixelsPerFrame of [160 * 120, 160 * 120 - 1]) {
  it(`runs zoompan qqvga in memory with a ${maxPixelsPerFrame}-pixel limit`, async () => {
    const volume = Volume.fromJSON({ "/in.rgba": Buffer.from(pixel), "/out.rgba": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: {
      maxPixelsPerFrame, maxFrames: 2, maxDurationSeconds: 1, maxMemoryBytes: 1024 * 1024,
      maxOutputBytes: 160 * 120 * 4
    } }), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "1x1", "-i", "/in.rgba",
        "-vf", "zoompan=s=qqvga:d=1", "-pix_fmt", "rgba", "-f", "rawvideo", "/out.rgba"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (maxPixelsPerFrame === 160 * 120) {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out.rgba"), Buffer.alloc(160 * 120 * 4, pixel));
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /maxPixelsPerFrame/);
      assert.equal(volume.readFileSync("/out.rgba", "utf8"), "KEEP");
    }
  });
}
