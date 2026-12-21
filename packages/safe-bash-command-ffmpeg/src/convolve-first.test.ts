import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four YUV444P frames at 4 fps, with a
// centered first impulse followed by moving point impulses on each plane.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/convolve-first.json.gz", import.meta.url))).toString()) as {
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

it("keeps first impulses per plane while all follows each moving impulse", async () => {
  for (const fixture of fixtures) {
    const width = Number(fixture.args[fixture.args.indexOf("-video_size") + 1]!.split("x")[0]);
    const size = width * width;
    const source = Buffer.from(fixture.files["0"]!, "hex");
    const impulses = Buffer.from(fixture.files["1"]!, "hex");
    const graph = fixture.args[fixture.args.indexOf("-filter_complex") + 1]!;
    const planes = Number(graph.split("planes=")[1]!.split(":")[0]);
    for (const selection of ["first", "all"]) for (const noise of [0, 0.5, 1]) {
      const expected = Buffer.from(source);
      for (let frame = 0; frame < 4; frame++) for (let plane = 0; plane < 3; plane++) {
        if (!(planes & (1 << plane))) continue;
        const impulseStart = ((selection === "first" ? 0 : frame) * 3 + plane) * size;
        const point = impulses.subarray(impulseStart, impulseStart + size).findIndex(value => value !== 0);
        const dx = point % width - width / 2, dy = Math.floor(point / width) - width / 2;
        const start = (frame * 3 + plane) * size;
        for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
          const shifted = source[start + ((y - dy + width) % width) * width + (x - dx + width) % width]!;
          const noiseSample = source[start + ((y + width / 2) % width) * width + (x + width / 2) % width]!;
          expected[start + y * width + x] = Math.min(255, Math.trunc(shifted + noise * noiseSample));
        }
      }
      const args = fixture.args.map(value => value === graph
        ? `[0:v][1:v]convolve=planes=${planes}:impulse=${selection}:noise=${noise}[v]` : value);
      const output = await run(fixture, args);
      assert.equal(output.result.exitCode, 0, output.stderr);
      assert.deepEqual(output.bytes, expected, `${fixture.name}: ${selection}, noise=${noise}`);
    }
  }
});

it("supports reversed input pads, numeric options, and downstream frame selection", async () => {
  const fixture = fixtures[0]!;
  const args = fixture.args.map(value => value === "/0" ? "/1" : value === "/1" ? "/0" :
    value.startsWith("[0:v]") ? "[1:v:0][0:v:0]convolve=1:0:0,select='eq(n,1)'[v]" : value);
  const output = await run(fixture, args);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.hex.slice(384, 768));
});

for (const [graph, message] of [
  ["[0:v][2:v]convolve[v]", "unavailable"],
  ["[0:v][1:v]convolve[wrong]", "mapped exactly once"],
  ["[0:v][1:v]convolve=planes=16[v]", "planes"],
  ["[0:v][1:v]convolve=impulse=2[v]", "impulse"],
  ["[0:v][1:v]convolve=noise=-1[v]", "noise"],
  ["[0:v][1:v]convolve=unknown=1[v]", "option"]
]) it(`rejects ${graph} before replacing output`, async () => {
  const fixture = fixtures[0]!;
  const output = await run(fixture, fixture.args.map(value => value.startsWith("[0:v]") ? graph! : value));
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes(message!), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});

it("enforces the output byte limit before replacing output", async () => {
  const output = await run(fixtures[0]!, undefined, { limits: { maxOutputBytes: 767 } });
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("maxOutputBytes"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});
