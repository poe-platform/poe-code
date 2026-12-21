import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: four main frames, two reference frames, widths 32, 48 and 64.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/msad-pass.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, [string, ...unknown[]]>;
  reference: { hex: string; stats: string };
}[];

async function run(fixture: typeof cases[number], options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({
    ...Object.fromEntries(Object.entries(fixture.files).map(([path, [hex]]) => [`/${path}`, Buffer.from(hex, "hex")])),
    "/out": "KEEP", "/stats": "KEEP"
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: [...fixture.args, "-y"], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const fixture of cases) {
  it(`matches recorded MSAD passthrough pixels and measurements: ${fixture.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
    assert.equal(volume.readFileSync("/stats", "utf8"), fixture.reference.stats || "KEEP");
  });
}

it("bounds passthrough frame storage, pixels, memory and output", async () => {
  const fixture = cases.find(item => item.reference.stats)!;
  for (const limits of [{ maxFrames: 5 }, { maxPixelsPerFrame: 1023 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
    const { result, stderr, volume } = await run(fixture, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    if (limits.maxOutputBytes !== undefined) assert.ok((volume.readFileSync("/stats") as Buffer).length <= limits.maxOutputBytes);
    else assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});
