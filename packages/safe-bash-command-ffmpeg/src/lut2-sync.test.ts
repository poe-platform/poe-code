import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: four main frames at 4 fps and four reference frames at 3 fps,
// at widths 16, 24 and 32, with default and nearest timestamp selection.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/lut2-sync.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, [string, ...unknown[]]>;
  reference: { hex: string; stats: string };
}[];

async function run(fixture = cases[0]!, options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({
    ...Object.fromEntries(Object.entries(fixture.files).map(([path, [hex]]) => [`/${path}`, Buffer.from(hex, "hex")])),
    "/out": "KEEP"
  });
  const args = [...fixture.args, "-y"];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const fixture of cases) {
  it(`matches recorded lut2 frame selection and pixels: ${fixture.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
  });
}

it("uses default timestamp selection when ts_sync_mode is omitted", async () => {
  const fixture = cases[0]!;
  const args = fixture.args.map(argument => argument.replace(":ts_sync_mode=default", ""));
  const { result, stderr, volume } = await run({ ...fixture, args });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
});

it("bounds mixed-rate lut2 frames, pixels, memory and output", async () => {
  for (const limits of [{ maxFrames: 8 }, { maxPixelsPerFrame: 255 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 3839 }]) {
    const { result, stderr, volume } = await run(cases[0], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});
