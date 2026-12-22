import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four main frames at 4 fps and four CLUTs at 3 fps.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/haldclut-sync.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string>; limits: FfmpegCommandsOptions["limits"] };
  expectedHex: string;
}[];

async function run(fixture = cases[0]!, limits = fixture.case.limits) {
  const volume = Volume.fromJSON({
    ...Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")])),
    "/out": "KEEP"
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const fixture of cases) {
  it(`matches recorded mixed-rate Hald pixels: ${fixture.case.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expectedHex);
    for (const [path, hex] of Object.entries(fixture.case.files)) {
      assert.equal((volume.readFileSync(path) as Buffer).toString("hex"), hex);
    }
  });
}

it("uses default Hald timestamp selection when omitted", async () => {
  const fixture = cases[0]!;
  const args = fixture.case.args.map(argument => argument.replace(":ts_sync_mode=default", ""));
  const { result, stderr, volume } = await run({ ...fixture, case: { ...fixture.case, args } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expectedHex);
});

it("bounds mixed-rate Hald frames, pixels, memory and output without replacing output", async () => {
  for (const limits of [{ maxFrames: 8 }, { maxPixelsPerFrame: 63 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 959 }]) {
    const { result, stderr, volume } = await run(cases[0], limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});
