import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { heatmapRows } from "./ssim360-heatmap.js";
import { ssim360 } from "./ssim360.js";

// FFmpeg 7.0.2 recordings: the same eight weights with independent map dimensions.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ssim360-heatmap.json.gz", import.meta.url))).toString()) as {
  inputHex: string; secondHex: string; framecrc: string; cases: { args: string[]; stats: string | null }[];
}[];

for (const fixture of fixtures) {
  for (const { args, stats } of fixture.cases) {
    it(`matches recorded heat map layout: ${args[7]} ${args[args.indexOf("-filter_complex") + 1]}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"), "/in2": Buffer.from(fixture.secondHex, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), fixture.framecrc);
      if (stats === null) assert.equal(volume.existsSync("/stats"), false);
      else assert.equal(volume.readFileSync("/stats", "utf8"), stats);
    });
  }
}

it("fills row-major cells, zeroes omitted weights and advances by line rather than frame ID", async () => {
  for (const [width, height] of [[4, 2], [8, 2], [4, 4]]) {
    const budget = new MediaBudgetTracker();
    const rows: number[][] = [];
    for await (const row of heatmapRows("chart\n90,1,1,1,1,8,8,8,8\n3,0.5", width!, height!, budget)) {
      rows.push(Array.from(row));
    }
    const cells = width! * height!;
    assert.deepEqual(rows, [
      [1, 1, 1, 1, 8, 8, 8, 8, ...Array<number>(cells - 8).fill(0)],
      [0.5, ...Array<number>(cells - 1).fill(0)]
    ]);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("admits map storage before parsing and releases it on failure or early close", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 63 });
  const tooLarge = heatmapRows("chart\n0,1", 4, 4, budget);
  await assert.rejects(tooLarge.next(), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);

  for (const data of ["chart", "chart\n0,1,2,3,4,5"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(heatmapRows(data, 2, 2, budget).next(), /heatmap syntax|too many entries/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }

  const retained = new MediaBudgetTracker();
  const rows = heatmapRows("chart\n0,1\n1,2", 4, 4, retained);
  await rows.next();
  assert.equal(retained.getStats().currentMemoryBytes, 64);
  await rows.return(undefined);
  assert.equal(retained.getStats().currentMemoryBytes, 0);
});

it("meters long heat-map rows incrementally and honors cancellation", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop heatmap parsing");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 2) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    const rows = heatmapRows(`chart\n0,${"1,".repeat(8192)}`, 128, 128, budget, controller.signal);
    await assert.rejects(rows.next(), error => error === reason);
    assert.equal(checks, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

function frame(hex: string) {
  const data = new Uint8Array(64 * 32 * 4);
  return { width: 64, height: 32, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels: Uint8Array.from(Buffer.from(hex, "hex")), rgba: data, width: 64, height: 32, format: 5, colorspace: 0, fullRange: 0 } };
}

const heatmapOptions = "use_tape=1:f=stats:default_heatmap_width=4:default_heatmap_height=4:heatmap_str=chart\n0,1,1,1,1,8,8,8,8";

it("preserves fractional histogram weights and main frame identity", async () => {
  const fixture = fixtures[0]!;
  const main = [frame(fixture.inputHex)];
  const budget = new MediaBudgetTracker();
  let report = "";
  const output = await ssim360(main, [frame(fixture.secondHex)],
    heatmapOptions.replace("0,1,1,1,1,8,8,8,8", "0,0.5,0.5,0.5,0.5,4,4,4,4"),
    budget, undefined, async (_, text) => { report = text; });
  assert.equal(output, main);
  assert.equal(report, fixture.cases[0]!.stats);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases weighted histogram and map storage without publishing reports on resource failure", async () => {
  const fixture = fixtures[0]!;
  for (const limits of [{ maxMemoryBytes: 64 }, { maxMemoryBytes: 1_048_735 }, { maxOutputBytes: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    let writes = 0;
    await assert.rejects(ssim360([frame(fixture.inputHex)], [frame(fixture.secondHex)], heatmapOptions,
      budget, undefined, async () => { writes++; }),
    error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop weighted tape");
    let checks = 0, writes = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(ssim360([frame(fixture.inputHex)], [frame(fixture.secondHex)], heatmapOptions,
      budget, controller.signal, async () => { writes++; }), error => error === reason);
    assert.equal(checks, 3);
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("validates independent heat-map dimensions", async () => {
  for (const key of ["default_heatmap_width", "default_heatmap_height"]) {
    for (const value of ["0", "-1", "4097", "1.5", "NaN"]) {
      await assert.rejects(ssim360([], [], `${key}=${value}`, new MediaBudgetTracker()),
        error => error instanceof Error && error.message === `ssim360: invalid ${key}`);
    }
  }
});
