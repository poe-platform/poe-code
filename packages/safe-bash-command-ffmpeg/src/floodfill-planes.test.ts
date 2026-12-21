import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFloodfill } from "./floodfill.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
// Complete three-frame outputs recorded with FFmpeg 7.0.2.
const cases = ["floodfill-planes", "floodfill-explicit"].flatMap(name =>
  JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString("utf8")) as {
    name: string; args: string[]; input: string; output: string; changed: number;
  }[]);
for (const fixture of cases) {
  it(`matches all source planes and frames: ${fixture.name}`, async () => {
    const input = Buffer.from(fixture.input, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.deepEqual(output, Buffer.from(fixture.output, "hex"));
    assert.equal(output.reduce((count, byte, i) => count + Number(byte !== input[i]), 0), fixture.changed);
  });
}

it("reserves four-plane storage, meters pixels, and releases aborted work", async () => {
  for (const pixelFormat of ["yuva444p", "gbrap"]) {
    const width = 16384, height = 1;
    const data = new Uint8Array(width * 4);
    const pixels = new Uint8Array(width * 4);
    const frame = { width, height, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
      ...(pixelFormat === "yuva444p" ? { native: { width, height, rgba: data, pixels, format: 79, colorspace: 5, fullRange: 0 } } : {}) };
    const options = "s0=-1:s1=0:s2=-1:s3=0:d0=0:d1=0:d2=0:d3=207";
    const budget = new MediaBudgetTracker();
    const output = await createFloodfill(options, pixelFormat, budget)(frame, 0);
    assert.equal(output.data[3], 207);
    assert.equal(output.data.at(-1), 207);
    assert.equal(frame.data[3], 0);
    assert.equal(frame.native?.pixels[width * 3] ?? 0, 0);
    assert.equal(output.ptsSeconds, frame.ptsSeconds);
    assert.equal(budget.getStats().currentMemoryBytes, data.byteLength + (frame.native?.pixels.byteLength ?? 0));
    const limited = new MediaBudgetTracker({ maxMemoryBytes: budget.getStats().peakMemoryBytes - 1 });
    await assert.rejects(createFloodfill(options, pixelFormat, limited)(frame, 0), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
    await assert.rejects(createFloodfill(options, pixelFormat, new MediaBudgetTracker({ maxPixelsPerFrame: width - 1 }))(frame, 0), /maxPixelsPerFrame/);
    const controller = new AbortController();
    const cancelled = new MediaBudgetTracker();
    let checks = 0;
    cancelled.checkCpu = () => { if (++checks === 3) controller.abort(new Error("stop four-plane floodfill")); };
    await assert.rejects(createFloodfill(options, pixelFormat, cancelled, controller.signal)(frame, 0), /stop four-plane floodfill/);
    assert.equal(cancelled.getStats().currentMemoryBytes, 0);
    const noMemory = new MediaBudgetTracker({ maxMemoryBytes: 1 });
    assert.equal(await createFloodfill("s0=-1:s1=1:s2=-1:s3=0:d3=207", pixelFormat, noMemory)(frame, 0), frame);
    assert.equal(await createFloodfill("s0=-1:s1=-1:s2=-1:s3=-1", pixelFormat, noMemory)(frame, 0), frame);
  }
});
