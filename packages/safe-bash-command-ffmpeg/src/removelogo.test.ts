import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked against axial-neighbor averages.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("fixtures/removelogo.json.gz", import.meta.url))).toString()) as
  { case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string }[];

async function run(fixture: typeof cases[number]["case"], filter?: string, options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")])));
  volume.writeFileSync("/out", "KEEP");
  const args = [...fixture.args];
  if (filter !== undefined) args[args.indexOf("-vf") + 1] = filter;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

for (const { case: fixture, expectedHex } of cases) {
  it(`matches recorded ${fixture.name}`, async () => {
    const { result, stderr, output } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
  });
}

it("preserves the same-format null control", async () => {
  const { case: fixture } = cases[0]!;
  const { result, stderr, output } = await run(fixture, "null");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from(fixture.files["/in"]!, "hex"));
});

it("supports positional filenames and lazy replay followed by trim", async () => {
  const { case: fixture, expectedHex } = cases[0]!;
  for (const filter of ["removelogo=/mask.pgm", "loop=loop=-1:size=3,removelogo=f=/mask.pgm,trim=end_frame=3"]) {
    const { result, stderr, output } = await run(fixture, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
  }
});

it("preserves existing output when a mask or resource limit fails", async () => {
  const { case: fixture } = cases[0]!;
  for (const filter of ["removelogo", "removelogo=f=/missing.pgm", "removelogo=f=/mask.pgm:unknown=1"]) {
    const { result, output } = await run(fixture, filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString(), "KEEP");
  }
  const { result, stderr, output } = await run(fixture, undefined, { limits: { maxOutputBytes: 100 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(output.toString(), "KEEP");
});
