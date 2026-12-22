import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four main YUV444P frames and two structure frames
// at 4 fps; the 3x3 structure
// alternates vertical and horizontal three-point lines on each plane.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/morpho-stop.json.gz", import.meta.url))).toString()) as {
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

it("accepts boolean shortest and numeric endall options with downstream selection", async () => {
  const fixture = fixtures[0]!;
  for (const option of ["shortest=true", "eof_action=1", "shortest=1:eof_action=repeat"]) {
    const args = fixture.args.map(value => value.startsWith("[0:v]") ?
      `[0:v][1:v]morpho=${option},select='eq(n,1)'[v]` : value);
    const output = await run(fixture, args);
    assert.equal(output.result.exitCode, 0, output.stderr);
    assert.equal(output.bytes.toString("hex"), fixture.hex.slice(6144));
  }
});

it("enforces the output byte limit before replacing output", async () => {
  const output = await run(fixtures[0]!, undefined, { limits: { maxOutputBytes: 6143 } });
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("maxOutputBytes"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});
