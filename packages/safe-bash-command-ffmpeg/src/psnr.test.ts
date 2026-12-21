import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 raw output and statistics, independently checked against samples.
const cases = ["psnr", "psnr-repeat", "psnr-pass"].flatMap(name =>
  JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString())) as {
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
  it(`matches recorded PSNR statistics and passthrough bytes: ${fixture.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), fixture.reference.stats);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
  });
}

it("supports f with unequal streams and downstream passthrough", async () => {
  const { result, stderr, volume } = await run(cases[0], "[0:v][1:v]psnr=f=/stats,null[v]");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(volume.readFileSync("/stats", "utf8"), cases[0]!.reference.stats);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), cases[0]!.reference.hex);
});

it("supports the f alias and identical-input infinity", async () => {
  const { result, stderr, volume } = await run(cases[0], "[0:v][0:v]psnr=f=/stats[v]");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(volume.readFileSync("/stats", "utf8"), Array.from({ length: 4 }, (_, n) =>
    `n:${n + 1} mse_avg:0.00 mse_y:0.00 mse_u:0.00 mse_v:0.00 psnr_avg:inf psnr_y:inf psnr_u:inf psnr_v:inf \n`).join(""));
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), cases[0]!.reference.hex);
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

it("bounds decoded frames and output for repeated references before replacing files", async () => {
  for (const limits of [{ maxFrames: 5 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
    const { result, stderr, volume } = await run(cases[3], undefined, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});

it("bounds decoded frames, report memory and output when passing reference EOF", async () => {
  for (const fixture of [cases[9]!, cases[11]!]) {
    for (const limits of [{ maxFrames: 5 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
      const { result, stderr, volume } = await run(fixture, undefined, { limits });
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
      assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
      assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    }
  }
});
