import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { psnr } from "./psnr.js";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 raw output and statistics, independently checked against samples.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/psnr-stop.json.gz", import.meta.url))).toString()) as {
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
  it(`stops PSNR at the shorter input with exact statistics and bytes: ${fixture.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), fixture.reference.stats);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
  });
}

it("bounds input frames, report memory, and output before replacing files", async () => {
  for (const limits of [{ maxFrames: 5 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
    const { result, stderr, volume } = await run(cases[0], undefined, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});

it("stops in either input order without modifying the input arrays", async () => {
  const data = new Uint8Array(4), pixels = new Uint8Array(3);
  const frame = { width: 1, height: 1, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { pixels, rgba: data, width: 1, height: 1, format: 5, colorspace: 0, fullRange: 0 } };
  for (const argument of ["shortest=1", "eof_action=endall", "shortest=0:eof_action=endall"]) {
    const next = { ...frame, ptsSeconds: 1 };
    for (const [main, reference] of [[[frame, next], [frame]], [[frame], [frame, next]], [[frame], []], [[], [frame]]]) {
      const length = main!.length;
      const budget = new MediaBudgetTracker();
      let stats = "";
      const output = await psnr(main!, reference!, `f=/stats:${argument}`, budget, async (_file, text) => { stats = text; });
      assert.deepEqual(output, main!.slice(0, Math.min(length, reference!.length)));
      assert.equal(main!.length, length);
      assert.equal(stats.split("\n").length - 1, output.length);
      if (output.length) assert.ok(stats.includes("psnr_avg:inf"));
    }
  }
});

it("rejects unsupported termination values without replacing output", async () => {
  for (const option of ["shortest=2", "eof_action=unknown"]) {
    const { result, volume } = await run(cases[0], `[0:v][1:v]psnr=f=/stats:${option}[v]`);
    assert.notEqual(result.exitCode, 0, option);
    assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});
