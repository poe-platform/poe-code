import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import { partitionVideoSegments } from "./video-segment.js";

// FFmpeg 7.0.2 recordings: eight gray frames at 4 fps, shifted by two ticks.
// Frame cuts select [0,3), [3,5), [5,8); time cuts select [0,1), [1,3), [3,8).
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/segment-shift.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  limits: FfmpegLimits;
  cases: { name: string; args: string[]; timebase: string; packets: number[][] }[];
};

for (const entry of fixture.cases) {
  it(entry.name, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const files = new Map<string, Uint8Array>([["/in", input]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: fixture.limits }), {
      command: "ffmpeg", args: entry.args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    const lines = new TextDecoder().decode(files.get("/out")).trim().split("\n");
    assert.ok(lines.includes(`#tb 0: ${entry.timebase}`));
    const packets = lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number));
    assert.deepEqual(packets, entry.packets);
    for (const packet of packets) {
      const frame = packet[2]! - 2;
      let a = 0;
      let b = 0;
      for (const byte of input.subarray(frame * 64, (frame + 1) * 64)) {
        a = (a + byte) % 65521;
        b = (b + a) % 65521;
      }
      assert.equal(packet[5], (b * 65536 + a) >>> 0);
    }
  });
}

it("partitions shifted timestamps without copying pixels and accounts for retained frames", async () => {
  const frames: MediaVideoFrame[] = Array.from({ length: 8 }, (_, index) => ({
    width: 1, height: 1, data: new Uint8Array(4),
    ptsSeconds: (index + 2) / 4, durationSeconds: 0.25, keyframe: true
  }));
  const retained = 3 * 24 + frames.length * 8;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: retained });
  const pads = await partitionVideoSegments(frames, [0.75, 1.25], budget, undefined, 4);
  assert.deepEqual(pads.map(pad => pad.map(frame => frames.indexOf(frame))), [[0], [1, 2], [3, 4, 5, 6, 7]]);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  await assert.rejects(partitionVideoSegments(frames, [0.75, 1.25],
    new MediaBudgetTracker({ maxMemoryBytes: retained - 1 }), undefined, 4), { limitName: "maxMemoryBytes" });
});

for (const branch of [0, 1, 2]) {
  it(`honors cancellation in shifted timestamp branch ${branch}`, async () => {
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
    const controller = new AbortController();
    const reason = new Error("stop shifted segment");
    let retained = 0;
    const args = [...fixture.cases[0]!.args];
    args[args.indexOf("-filter_complex") + 1] = "[0:v]setpts=PTS+2,segment=timestamps=0.75|1.25[s0][s1][s2];" +
      [0, 1, 2].map(index => `[s${index}]${branch === index ? "showinfo," : ""}${index === 2 ? "null[out]" : "nullsink"}`).join(";");
    args[args.indexOf("-map") + 1] = "[out]";
    await assert.rejects(executeWithFiles(createFfmpegCommand({ limits: fixture.limits }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: controller.signal,
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { if (new TextDecoder().decode(bytes).includes(" n:")) controller.abort(reason); } }
    }, files), error => error === reason);
    assert.equal(files.has("/out"), false);
    assert.equal(retained, 0);
  });
}
