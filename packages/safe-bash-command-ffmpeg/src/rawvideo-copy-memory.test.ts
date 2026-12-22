import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 copies these two raw YUV420P frames unchanged, including from AVI.
const raw = Buffer.from(Array.from({ length: 192 }, (_, index) => index % 96));
const avi = gunzipSync(readFileSync(new URL("./fixtures/rawvideo-copy.avi.gz", import.meta.url)));
const aviPixels = Buffer.concat([Buffer.alloc(256, 81), Buffer.alloc(64, 90), Buffer.alloc(64, 240)]);
const rawArgs = ["-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in"];
const cases = [
  { name: "copyinkf", input: raw, expected: raw, args: [...rawArgs, "-copyinkf"] },
  { name: "copypriorss", input: raw, expected: raw, args: [...rawArgs, "-copypriorss", "1"] },
  { name: "AVI", input: avi, expected: Buffer.concat([aviPixels, aviPixels]), args: ["-i", "/in"] }
];

for (const fixture of cases) {
  for (const remaining of [1, fixture.expected.length - 1, fixture.expected.length]) {
    it(`admits ${fixture.name} final copy buffer with ${remaining} bytes remaining`, async t => {
      const limits = { maxMemoryBytes: Infinity, maxOutputBytes: fixture.expected.length };
      let getStats: MediaBudgetTracker["getStats"] | undefined;
      let baseline = 0;
      const check = MediaBudgetTracker.prototype.checkOutputBytes;
      t.mock.method(MediaBudgetTracker.prototype, "checkOutputBytes", function (this: MediaBudgetTracker, bytes: number) {
        if (!getStats && bytes === fixture.expected.length) {
          getStats = this.getStats.bind(this);
          baseline = this.getStats().currentMemoryBytes;
          // Admit the input separately so it cannot mask the final allocation.
          limits.maxMemoryBytes = baseline + remaining;
        }
        check.call(this, bytes);
      });
      const volume = Volume.fromJSON({ "/in": fixture.input });
      let stderr = "";
      let reserved = 0;
      const metrics: ReturnType<MediaBudgetTracker["getStats"]>[] = [];
      const result = await executeWithVolume(createFfmpegCommand({ limits, onMetrics(stats) { metrics.push(stats); } }), {
        command: "ffmpeg", args: ["-v", "error", "-y", ...fixture.args,
          "-c:v", "copy", "-f", "rawvideo", "/out",
          "-c:v", "copy", "-f", "rawvideo", "/second"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.ok(getStats, "must reach output admission");
      assert.equal(getStats().currentMemoryBytes, 0);
      assert.equal(reserved, 0);
      assert.deepEqual(volume.readFileSync("/in"), fixture.input);
      if (remaining < fixture.expected.length) {
        assert.equal(result.exitCode, 1, stderr);
        assert.ok(stderr.includes("maxMemoryBytes"));
        assert.ok(!volume.existsSync("/out") || volume.statSync("/out").size === 0);
        assert.equal(volume.existsSync("/second"), false);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out"), fixture.expected);
        assert.deepEqual(volume.readFileSync("/second"), fixture.expected);
        assert.equal(metrics.length, 2);
        for (const stats of metrics) {
          assert.ok(stats.peakMemoryBytes >= baseline + fixture.expected.length);
          assert.equal(stats.currentMemoryBytes, baseline, "release each output before the next");
        }
      }
    });
  }
}

it("keeps the rawvideo copy output limit independent of memory", async () => {
  const volume = Volume.fromJSON({ "/in": raw, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: raw.length - 1 } }), {
    command: "ffmpeg", args: ["-v", "error", "-y", ...rawArgs, "-c", "copy", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("maxOutputBytes"));
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

for (const abort of [false, true]) {
  it(`releases the final copy buffer after ${abort ? "cancellation" : "a failed output write"}`, async t => {
    let getStats: MediaBudgetTracker["getStats"] | undefined;
    let baseline = 0;
    const check = MediaBudgetTracker.prototype.checkOutputBytes;
    t.mock.method(MediaBudgetTracker.prototype, "checkOutputBytes", function (this: MediaBudgetTracker, bytes: number) {
      if (!getStats && bytes === raw.length) {
        getStats = this.getStats.bind(this);
        baseline = this.getStats().currentMemoryBytes;
      }
      check.call(this, bytes);
    });
    const controller = new AbortController();
    const failure = new Error("output stopped");
    const volume = Volume.fromJSON({ "/in": raw });
    let reserved = 0;
    let writes = 0;
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", ...rawArgs, "-c", "copy", "-f", "rawvideo", "pipe:1"],
      cwd: "/", env: {}, signal: controller.signal,
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      stdin: (async function* () {})(),
      stdout: { async write() {
        writes++;
        assert.equal(getStats!().currentMemoryBytes, baseline + raw.length);
        if (abort) controller.abort(failure);
        throw failure;
      } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (abort) await assert.rejects(execution, error => error === failure);
    else {
      assert.equal((await execution).exitCode, 1);
      assert.ok(stderr.includes(failure.message));
    }
    assert.equal(writes, 1);
    assert.equal(getStats!().currentMemoryBytes, 0);
    assert.equal(reserved, 0);
  });
}
