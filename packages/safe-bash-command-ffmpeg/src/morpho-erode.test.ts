import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four YUV444P frames at 4 fps; the 3x3 structure
// alternates vertical and horizontal three-point lines on each plane.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/morpho-erode.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; hex: string;
}[];

async function run(fixture: typeof fixtures[number], args = fixture.args,
  limits: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const files = Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(limits), {
    command: "ffmpeg", args: ["-y", ...args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of fixtures) it(`matches recorded ${fixture.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.hex);
});

it("uses pad order, numeric positional options, and downstream frame selection", async () => {
  const fixture = fixtures[1]!;
  const args = fixture.args.map(value => value === "/0" ? "/1" : value === "/1" ? "/0" :
    value === "16x16" ? "3x3" : value === "3x3" ? "16x16" :
    value.startsWith("[0:v]") ? "[1:v:0][0:v:0]morpho=0:1:1,select='eq(n,1)'[v]" : value);
  const output = await run(fixture, args);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.hex.slice(1536, 3072));
});

for (const [graph, message] of [
  ["[0:v]morpho[v]", "two video inputs"],
  ["[0:v][2:v]morpho[v]", "unavailable"],
  ["[0:v][1:v]morpho[wrong]", "mapped exactly once"],
  ["[0:v][1:v]morpho=mode=bogus[v]", "mode"],
  ["[0:v][1:v]morpho=planes=16[v]", "planes"],
  ["[0:v][1:v]morpho=structure=2[v]", "structure"],
  ["[0:v][1:v]morpho=unknown=1[v]", "option"]
]) it(`rejects ${graph} before replacing output`, async () => {
  const fixture = fixtures[0]!;
  const output = await run(fixture, fixture.args.map(value => value.startsWith("[0:v]") ? graph! : value));
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes(message!), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});

it("enforces the output byte limit before replacing output", async () => {
  const output = await run(fixtures[0]!, undefined, { limits: { maxOutputBytes: 3071 } });
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("maxOutputBytes"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});
