import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./packed16-ya8.fixture.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output, identical with scalar and threaded execution.
async function run(fixture: typeof fixtures[number], args = fixture.args, maxOutputBytes?: number) {
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg", args: ["-y", ...args], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const fixture of fixtures) {
  it(`retains packed 16-bit precision in YA8 luma: ${fixture.name}`, async () => {
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    const result = await run(fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, expected.length);
    assert.equal(result.output.findIndex((value, index) => index % 2 === 0 && value !== expected[index]), -1,
      "first differing luma byte across both frames");
  });
}

for (const filter of [undefined, "format=ya8"]) {
  it(`retains packed RGB16 luma with ${filter ?? "no explicit filter"}`, async () => {
    const fixture = fixtures[0]!;
    const args = [...fixture.args];
    args.splice(args.indexOf("-vf"), 2, ...(filter ? ["-vf", filter] : []));
    const result = await run(fixture, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, inflateSync(Buffer.from(fixture.output, "base64")));
  });
}

it("checks packed RGB16 to YA8 output limits before replacing the destination", async () => {
  const fixture = fixtures[0]!;
  const expected = inflateSync(Buffer.from(fixture.output, "base64"));
  const result = await run(fixture, fixture.args, expected.length - 1);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "KEEP");
});
