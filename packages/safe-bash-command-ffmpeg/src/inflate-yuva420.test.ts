import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { inflate } from "./inflate.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: positive and negative center impulses in every plane.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/inflate-yuva420.json.gz", import.meta.url))).toString()) as {
  input: string; cases: { filter: string; output: string }[];
};
const input = Buffer.from(fixture.input, "hex");

for (const { filter, output } of [...fixture.cases,
  { filter: "null", output: fixture.input },
  { filter: "inflate=0:0:0:0", output: fixture.input },
  { filter: "inflate=enable=0", output: fixture.input }
]) {
  it(`preserves YUVA420P plane sizes and thresholds for ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva420p", "-video_size", "16x12",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-pix_fmt", "yuva420p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(output, "hex"));
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("charges YUVA420P output buffers and checks CPU while retaining metadata", async () => {
  const pixels = input.subarray(0, 480);
  const data = new Uint8Array(16 * 12 * 4);
  const frame = { data, width: 16, height: 12, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width: 16, height: 12, format: 33, colorspace: 5, fullRange: 0 } };
  const [unchanged] = await inflate([frame], "0:0:0:0", "yuva420p", new MediaBudgetTracker({ maxMemoryBytes: 0 }));
  assert.equal(unchanged, frame);
  await assert.rejects(inflate([frame], "", "yuva420p",
    new MediaBudgetTracker({ maxMemoryBytes: pixels.length + data.length - 1 })), /maxMemoryBytes/);
  const budget = new MediaBudgetTracker();
  const [filtered] = await inflate([frame], "", "yuva420p", budget);
  assert.deepEqual(filtered!.native!.pixels, new Uint8Array(Buffer.from(fixture.cases[0]!.output, "hex").subarray(0, 480)));
  assert.equal(filtered!.ptsSeconds, frame.ptsSeconds);
  assert.equal(filtered!.durationSeconds, frame.durationSeconds);
  assert.equal(filtered!.keyframe, frame.keyframe);
  assert.equal(budget.getStats().currentMemoryBytes, pixels.length + data.length);
  assert.deepEqual(pixels, Buffer.from(fixture.input, "hex").subarray(0, 480));
  assert.deepEqual(data, new Uint8Array(data.length));
  let checks = 0;
  const limited = new MediaBudgetTracker();
  limited.checkCpu = () => { if (++checks === 4) throw new Error("stop inflate CPU"); };
  await assert.rejects(inflate([frame], "", "yuva420p", limited), /stop inflate CPU/);
  assert.equal(checks, 4);
});
