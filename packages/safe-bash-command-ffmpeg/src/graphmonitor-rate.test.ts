import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaTrack } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { graphmonitorFrames } from "./graphmonitor.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: four 4-fps video frames, or eight 512-sample stereo blocks at 8000 Hz.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/monitor-rate.json.gz", import.meta.url))).toString()) as {
  inputs: Record<string, string>;
  cases: { name: string; filter: string; args: string[]; width: number; height: number; rate: number; expectedFrames: number; sha256: string }[];
};
for (const entry of fixture.cases) {
  it(`schedules monitor frames through EOF: ${entry.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputs[entry.filter]!, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: entry.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, entry.width * entry.height * 4 * entry.expectedFrames);
    assert.equal(createHash("sha256").update(output).digest("hex"), entry.sha256);
  });
}

for (const rate of [4, 8]) for (const audio of [false, true]) {
  it(`preserves the ${rate}-fps clock and reciprocal duration for ${audio ? "audio" : "video"}`, async () => {
    const timescale = audio ? 8000 : 4;
    const track: MediaTrack = {
      id: 1, type: audio ? "audio" : "video", handlerType: audio ? "soun" : "vide", language: "und", enabled: true,
      timescale, duration: audio ? 4096 : 4, codecDescriptions: [],
      samples: Array.from({ length: audio ? 8 : 4 }, (_, index) => ({
        pts: index * (audio ? 512 : 1), dts: index * (audio ? 512 : 1), duration: audio ? 512 : 1,
        data: new Uint8Array(), size: 0, cts: 0, isKeyframe: true, sampleDescriptionIndex: 0
      }))
    };
    let count = 0;
    const budget = new MediaBudgetTracker();
    for await (const frame of graphmonitorFrames(track, `${audio ? "agraphmonitor" : "graphmonitor"}=s=32x32:r=${rate}:f=none`, "input", budget)) {
      assert.equal(frame.ptsSeconds, count++ / rate);
      assert.equal(frame.durationSeconds, 1 / rate);
    }
    assert.equal(count, audio ? (rate === 4 ? 3 : 5) : (rate === 4 ? 4 : 7));
    assert.equal(budget.getStats().decodedFrames, count);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}
