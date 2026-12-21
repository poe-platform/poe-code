import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/drawgraph-bar.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; inputHex: string; nativeHex: string }[];

// FFmpeg 7.0.2 recordings, independently checked against the four-series pixel model.
for (const fixture of cases) {
  it(`matches native metadata bars: ${fixture.name}`, async () => {
    const files = new Map([["/in", Buffer.from(fixture.inputHex, "hex") as Uint8Array]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(files.get("/out")!).toString("hex"), fixture.nativeHex);
  });
}

it("rejects an oversized graph before allocating its canvas", async () => {
  const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
  const { renderDrawgraph } = await import("./drawgraph.js");
  const budget = new MediaBudgetTracker({ maxPixelsPerFrame: 100 });
  await assert.rejects(renderDrawgraph([{ ptsSeconds: 0 }], "drawgraph=mode=bar:s=10000x10000", budget), /maxPixelsPerFrame/);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("charges both the live canvas and retained output snapshots", async () => {
  const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
  const { renderDrawgraph } = await import("./drawgraph.js");
  // One canvas and one snapshot fit, but retaining a second snapshot must fail.
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4 * 17 * 4 * 2 + 128 });
  await assert.rejects(renderDrawgraph([{ ptsSeconds: 0 }, { ptsSeconds: 0.01 }],
    "drawgraph=mode=bar:s=4x17:r=100", budget), /maxMemoryBytes/);
});

it("releases the live canvas after rendering", async () => {
  const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
  const { renderDrawgraph } = await import("./drawgraph.js");
  const budget = new MediaBudgetTracker();
  await renderDrawgraph([{ ptsSeconds: 0 }, { ptsSeconds: 0.01 }], "drawgraph=mode=bar:s=4x17:r=100", budget);
  assert.equal(budget.getStats().currentMemoryBytes, (4 * 17 * 4 + 128) * 2);
});

it("allows cancellation while initializing a large canvas", async () => {
  const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
  const { renderDrawgraph } = await import("./drawgraph.js");
  const controller = new AbortController();
  const reason = new Error("stop graph rendering");
  const timer = setImmediate(() => controller.abort(reason));
  try {
    const budget = new MediaBudgetTracker();
    await assert.rejects(renderDrawgraph([{ ptsSeconds: 0 }], "drawgraph=mode=bar:s=2048x2048", budget, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearImmediate(timer); }
});

for (const interrupt of ["cancel", "cpu"] as const) {
  it(`checks ${interrupt} while filling a tall bar`, async () => {
    const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
    const { renderDrawgraph } = await import("./drawgraph.js");
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop bar fill");
    let timer: ReturnType<typeof setImmediate> | undefined;
    const frame = {
      ptsSeconds: 0,
      get filterMetadata() {
        if (interrupt === "cancel") timer = setImmediate(() => controller.abort(reason));
        else budget.checkCpu = () => { throw reason; };
        return { value: "1" };
      }
    };
    try {
      await assert.rejects(renderDrawgraph([frame],
        "drawgraph=m1=value:min=0:max=1:mode=bar:s=1x100000", budget, controller.signal),
        error => error === reason);
      // Aborting during the fill must happen before allocating an output snapshot.
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } finally { clearImmediate(timer); }
  });
}
