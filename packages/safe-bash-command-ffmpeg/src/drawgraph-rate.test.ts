import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { renderDrawgraph } from "./drawgraph.js";

const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/drawgraph-rate.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; inputHex: string; nativeHex: string }[];

// FFmpeg 7.0.2 recordings: seven 100 Hz metadata updates, output at 100 or 50 Hz.
for (const fixture of cases) {
  it(`matches native graph scheduling: ${fixture.name}`, async () => {
    const files = new Map([["/in", Buffer.from(fixture.inputHex, "hex") as Uint8Array]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: {
      maxCpuMs: 1000, maxMemoryBytes: 16777216
    } }), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(files.get("/out")!);
    assert.equal(output.length, fixture.name.endsWith("/variant") ? 1088 : 1904);
    assert.equal(output.toString("hex"), fixture.nativeHex);
  });
}

for (const slide of ["frame", "replace", "scroll", "rscroll"]) {
  it(`retains every metadata update in ${slide} history between snapshots`, async () => {
    const input = Array.from({ length: 7 }, (_, n) => ({
      ptsSeconds: n / 100, filterMetadata: { value: String(n) }
    }));
    const expression = `drawgraph=m1=value:min=0:max=6:mode=dot:slide=${slide}:s=3x7`;
    const full = await renderDrawgraph(input, `${expression}:r=100`, new MediaBudgetTracker());
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 3 * 7 * 4 + 4 * (3 * 7 * 4 + 128) });
    const reduced = await renderDrawgraph(input, `${expression}:r=50`, budget);
    const frames = reduced.decodedVideoFrames!;
    assert.deepEqual(frames.map(frame => frame.ptsSeconds), [0, 0.02, 0.04, 0.06]);
    assert.deepEqual(frames.map(frame => frame.data), [0, 1, 3, 5].map(n => full.decodedVideoFrames![n]!.data));
    assert.equal(budget.getStats().currentMemoryBytes, 4 * (3 * 7 * 4 + 128));
  });
}

it("checks CPU for metadata updates that do not emit a snapshot", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("stop duplicate timestamp");
  const input = [{ ptsSeconds: 0 }, {
    get ptsSeconds() {
      budget.checkCpu = () => { throw reason; };
      return 0.01;
    }
  }];
  await assert.rejects(renderDrawgraph(input, "drawgraph=mode=dot:s=4x17:r=25", budget), error => error === reason);
});
