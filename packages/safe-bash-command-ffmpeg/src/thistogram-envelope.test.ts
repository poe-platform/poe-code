import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: short/long options, both colors, envelope off/on,
// and 8, 16, 24 square inputs. No reference process is needed to run these tests.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/thistogram-envelope.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; expectedHex: string; expectedMetadata: string[];
}[];

async function run(fixture: typeof fixtures[number], limits: FfmpegLimits = {}, args = fixture.args) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-y", ...args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const fixture of fixtures) {
  it(`matches recorded ${fixture.name}`, async () => {
    const result = await run(fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.expectedHex);
    assert.deepEqual(result.stderr.split("\n").filter(line => line.startsWith("lavfi.")), fixture.expectedMetadata);
  });
}

it("keeps the destination when output or diagnostic bytes exceed the limit", async () => {
  const fixture = fixtures[2]!;
  for (const diagnostics of [false, true]) {
    const args = fixture.args.map((arg, index) => arg.startsWith("thistogram=") && diagnostics ? `${arg},showinfo`
      : diagnostics && index === fixture.args.lastIndexOf("rawvideo") ? "null" : arg);
    const result = await run(fixture, { maxOutputBytes: diagnostics ? 128 : 3071 }, args);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /maxOutputBytes/);
    assert.equal(result.output.toString(), "KEEP");
  }
});
