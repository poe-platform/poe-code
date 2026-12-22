import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 YUV420P output, including the independently decoded luma baseline.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("fixtures/codecview-qp.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; inputHex: string; expectedHex: string }[];

async function run(fixture: typeof cases[number], filter?: string, options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"), "/out": "KEEP" });
  const args = ["-y", ...fixture.args];
  if (filter !== undefined) args[args.indexOf("-vf") + 1] = filter;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

for (const fixture of cases) {
  it(`matches recorded ${fixture.name}`, async () => {
    const { result, stderr, output } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
  });
}

it("preserves the null control", async () => {
  const fixture = cases[0]!;
  const { result, stderr, output } = await run(fixture, "null");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from(fixture.inputHex, "hex"));
});

it("keeps QP metadata lazy through infinite replay and downstream trim", async () => {
  const fixture = cases[1]!;
  const { result, stderr, output } = await run(fixture, "loop=loop=-1:size=1,qp=12,codecview=qp=1,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex").subarray(0, 16 * 16 * 3 / 2 * 3));
});

it("leaves pixels untouched when qp metadata is unused or codecview is disabled", async () => {
  const fixture = cases[0]!;
  for (const filter of ["qp=12", "qp=24,codecview=qp=0", "qp,codecview=qp=1"]) {
    const { result, stderr, output } = await run(fixture, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(fixture.inputHex, "hex"));
  }
});

it("supports named QP expressions and updates existing QP metadata", async () => {
  const fixture = cases[2]!;
  const { result, stderr, output } = await run(fixture, "qp=qp=12,qp=qp*2,codecview=qp=true");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
});

it("bounds output before replacing an existing file", async () => {
  const { result, stderr, output } = await run(cases[1]!, undefined, { limits: { maxOutputBytes: 100 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});

for (const filter of ["codecview=qp=2", "codecview=unknown=1", "qp=unknown", "qp=qp="]) {
  it(`rejects invalid ${filter} without replacing output`, async () => {
    const { result, output } = await run(cases[0]!, filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString(), "KEEP");
  });
}
