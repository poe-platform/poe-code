import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { ssim360 } from "./ssim360.js";

// Recorded FFmpeg 7.0.2 YUV444P tape reports and independently checked frame CRCs.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ssim360-chroma.json.gz", import.meta.url))).toString()) as {
  args: string[]; inputHex: string; secondHex: string; framecrc: string; stats: string[];
}[];

for (const fixture of fixtures) {
  for (const chroma of [0, 1]) {
    it(`matches tape means, median and passthrough at ${fixture.args[7]}, chroma=${chroma}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"), "/in2": Buffer.from(fixture.secondHex, "hex") });
      const args = [...fixture.args];
      args[args.indexOf("-filter_complex") + 1] = `[0:v][1:v]ssim360=stats_file=stats:use_tape=1:compute_chroma=${chroma}[out]`;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), fixture.framecrc);
      assert.equal(volume.readFileSync("/stats", "utf8"), fixture.stats[chroma]);
    });
  }
}

function frame(hex: string, guardChroma = false) {
  const data = new Uint8Array(64 * 32 * 4);
  const pixels = Uint8Array.from(Buffer.from(hex, "hex"));
  return { width: 64, height: 32, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels: guardChroma ? new Proxy(pixels, {
      get(target, key) {
        if (typeof key === "string" && Number.isInteger(Number(key))) {
          assert.ok(Number(key) < 64 * 32, "disabled chroma must not be sampled");
        }
        return Reflect.get(target, key, target);
      }
    }) : pixels, rgba: data, width: 64, height: 32, format: 5, colorspace: 0, fullRange: 0 } };
}

it("does not sample disabled chroma or change the retained main frames", async () => {
  const fixture = fixtures[0]!;
  const main = [frame(fixture.inputHex, true)];
  const budget = new MediaBudgetTracker();
  let report = "";
  const output = await ssim360(main, [frame(fixture.secondHex, true)],
    "use_tape=1:compute_chroma=0:f=stats", budget, undefined, async (_, text) => { report = text; });
  assert.equal(output, main);
  assert.equal(report, fixture.stats[0]);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("admits scratch and report storage and releases it on rejection", async () => {
  const fixture = fixtures[0]!;
  for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: 524383 }, { maxOutputBytes: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    let writes = 0;
    await assert.rejects(ssim360([frame(fixture.inputHex)], [frame(fixture.secondHex)],
      "use_tape=1:compute_chroma=0:f=stats", budget, undefined, async () => { writes++; }),
    error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("honors cancellation and CPU limits during luma tape samples and histogram work", async () => {
  const fixture = fixtures[0]!;
  for (const stopAt of [3, 5]) {
    for (const cancel of [false, true]) {
      const controller = new AbortController();
      const reason = new Error("stop luma tape");
      const budget = new MediaBudgetTracker();
      let checks = 0, writes = 0;
      budget.checkCpu = () => {
        if (++checks === stopAt) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(ssim360([frame(fixture.inputHex)], [frame(fixture.secondHex)],
        "use_tape=1:compute_chroma=0:f=stats", budget, controller.signal, async () => { writes++; }),
      error => error === reason);
      assert.equal(checks, stopAt);
      assert.equal(writes, 0);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
});
