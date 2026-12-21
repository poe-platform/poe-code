import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output: four main frames at 4 fps, four reference frames at 3 fps.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ssim-sync.json.gz", import.meta.url))).toString()) as {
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
  it(`matches timestamp-synchronized SSIM statistics and bytes: ${fixture.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), fixture.reference.stats);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
  });
}

it("uses timestamp matching by default, including the repeated final main frame", async () => {
  const fixture = cases[2]!;
  const { result, stderr, volume } = await run(fixture, "[0:v][1:v]ssim=f=/stats,null[v]");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(volume.readFileSync("/stats", "utf8"), fixture.reference.stats);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
});

it("rejects an unknown timestamp mode before replacing output", async () => {
  const { result, stderr, volume } = await run(cases[0], "[0:v][1:v]ssim=f=/stats:ts_sync_mode=unknown[v]");
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /ts_sync_mode/);
  assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

it("bounds decoded frames, synchronized output, and reports before replacing files", async () => {
  for (const limits of [{ maxFrames: 7 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
    const { result, stderr, volume } = await run(cases[0], undefined, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});

it("includes the repeated final frame in the raw output limit", async () => {
  const { result, stderr, volume } = await run(cases[0], undefined, { limits: { maxOutputBytes: 3839 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
