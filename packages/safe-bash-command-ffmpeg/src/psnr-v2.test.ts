import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { psnr } from "./psnr.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 raw output and statistics, independently checked against samples.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/psnr-v2.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, [string, ...unknown[]]>;
  reference: { hex: string; stats: string };
}[];

async function run(fixture = cases[0]!, filter?: string, options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({
    ...Object.fromEntries(Object.entries(fixture.files).map(([path, [hex]]) => [`/${path}`, Buffer.from(hex, "hex")])),
    "/out": "KEEP", "/stats": "KEEP"
  });
  const args = [...fixture.args, "-y"];
  if (filter) args[args.indexOf("-filter_complex") + 1] = filter;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const fixture of cases) {
  it(`matches recorded PSNR version 2 statistics and passthrough bytes: ${fixture.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), fixture.reference.stats);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
  });
}

it("supports stats_file and identical-input infinity with version 2 peaks", async () => {
  const { result, stderr, volume } = await run(cases[0], "[0:v][0:v]psnr=stats_file=/stats:stats_version=2:output_max=1[v]");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(volume.readFileSync("/stats", "utf8"), cases[0]!.reference.stats.split("\n")[0] + "\n" + Array.from({ length: 4 }, (_, n) =>
    `n:${n + 1} mse_avg:0.00 mse_y:0.00 mse_u:0.00 mse_v:0.00 psnr_avg:inf psnr_y:inf psnr_u:inf psnr_v:inf max_avg:255 max_y:255 max_u:255 max_v:255 \n`).join(""));
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), cases[0]!.reference.hex);
});

it("omits peak fields when output_max is disabled", async () => {
  const { result, stderr, volume } = await run(cases[0], "[0:v][1:v]psnr=f=/stats:stats_version=2:output_max=0[v]");
  assert.equal(result.exitCode, 0, stderr);
  const expected = cases[0]!.reference.stats
    .replace(",max_avg,max_y,max_u,max_v", "")
    .replaceAll("max_avg:255 max_y:255 max_u:255 max_v:255 ", "");
  assert.equal(volume.readFileSync("/stats", "utf8"), expected);
});

it("rejects invalid versions and peaks on version 1 without replacing files", async () => {
  for (const options of ["stats_version=0", "stats_version=3", "stats_version=", "output_max=1", "stats_version=2:output_max=2"]) {
    const { result, volume } = await run(cases[0], `[0:v][1:v]psnr=f=/stats:${options}[v]`);
    assert.notEqual(result.exitCode, 0, options);
    assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});

it("accounts for version 2 report storage and checks CPU and cancellation within a plane", async () => {
  const width = 128, height = 64;
  const data = new Uint8Array(width * height * 4);
  const frame = { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels: new Uint8Array(width * height * 3), rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
  const argument = "f=/stats:stats_version=2:output_max=1";
  for (const limits of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(psnr([frame], [frame], argument, budget, async () => assert.fail("must not write")),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  for (const cancel of [false, true]) {
    const reason = new Error("stop psnr");
    const controller = new AbortController();
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(psnr([frame], [frame], argument, budget, async () => assert.fail("must not write"), controller.signal),
      error => error === reason);
    assert.equal(checks, 3);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bounds decoded frames, retained memory, and statistics before replacing files", async () => {
  for (const limits of [{ maxFrames: 7 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
    const { result, stderr, volume } = await run(cases[0], undefined, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});
