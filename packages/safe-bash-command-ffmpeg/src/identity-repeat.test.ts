import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: four differing YUV444P frames at 32, 48 and 64 pixels square.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/identity-repeat.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, [string, ...unknown[]]>;
  reference: { hex: string; stats: string };
}[];

async function run(fixture = cases[0]!, metadata = true, options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({
    ...Object.fromEntries(Object.entries(fixture.files).map(([path, [hex]]) => [`/${path}`, Buffer.from(hex, "hex")])),
    "/out": "KEEP", "/stats": "KEEP"
  });
  const args = [...fixture.args, "-y"];
  if (!metadata) args[args.indexOf("-filter_complex") + 1] = "[0:v][1:v]identity=eof_action=repeat[v]";
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const fixture of cases) {
  for (const metadata of [false, true]) {
    it(`matches recorded repeated identity pixels and per-plane scores: ${fixture.name}, metadata=${metadata}`, async () => {
      const { result, stderr, volume } = await run(fixture, metadata);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.reference.hex);
      assert.equal(volume.readFileSync("/stats", "utf8"), metadata ? fixture.reference.stats : "KEEP");
    });
  }
}

it("bounds identity frame storage, pixels, memory and metadata output", async () => {
  for (const limits of [{ maxFrames: 5 }, { maxPixelsPerFrame: 1023 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 100 }]) {
    const { result, stderr, volume } = await run(cases[0], true, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    if (limits.maxOutputBytes !== undefined) assert.ok((volume.readFileSync("/stats") as Buffer).length <= limits.maxOutputBytes);
    else assert.equal(volume.readFileSync("/stats", "utf8"), "KEEP");
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});
