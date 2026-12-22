import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked against a natural cubic model.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/curves-tone.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string;
}[];

async function run(fixture: typeof cases[number], limits: FfmpegLimits = {}, filter?: string) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  const args = [...fixture.case.args];
  if (filter !== undefined) args[args.indexOf("-vf") + 1] = filter;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of cases) it(`matches recorded ${fixture.case.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
});

it("preserves output when curves input, output, memory or pixel limits are exceeded", async () => {
  const fixture = cases[1]!;
  const length = Buffer.from(fixture.case.files["/in"]!, "hex").length;
  for (const limits of [
    { maxInputBytes: length - 1 }, { maxOutputBytes: length - 1 },
    { maxMemoryBytes: 255 }, { maxPixelsPerFrame: 63 }
  ]) {
    const output = await run(fixture, limits);
    assert.notEqual(output.result.exitCode, 0);
    assert.ok(output.stderr.includes(Object.keys(limits)[0]!) || "maxInputBytes" in limits && output.stderr.includes("EFBIG"), output.stderr);
    assert.equal(output.bytes.toString(), "KEEP");
  }
});

for (const filter of ["curves=preset=unknown", "curves=preset=darker:bogus=1"]) {
  it(`rejects ${filter} without replacing output`, async () => {
    const output = await run(cases[0]!, {}, filter);
    assert.notEqual(output.result.exitCode, 0);
    assert.ok(output.stderr.includes("curves"), output.stderr);
    assert.equal(output.bytes.toString(), "KEEP");
  });
}
