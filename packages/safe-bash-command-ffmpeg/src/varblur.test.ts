import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import cases from "./fixtures/varblur.json" with { type: "json" };
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(main: Buffer, radius: Buffer, width: number, height: number, graph: string, maxMemoryBytes?: number) {
  const volume = Volume.fromJSON({ "/in": main, "/in2": radius, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    command: "ffmpeg", args: ["-v", "info", "-y", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", path]),
    "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), main);
  assert.deepEqual(volume.readFileSync("/in2"), radius);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings: constant main 37+11*t, radius (61*x+17*y+43*t)%256;
// null controls use main (13*x+29*y+37*t)%256. Both streams are gray at 4 fps.
for (const [width, height, count, filteredHash, nullHash] of [
  [64, 32, 4, "bf78700485b112f3eb620e589af3440b4e5ca7275729f2ec7c280157197b1046", "0ff4c88006176c63fee3ef241f49e7fa74dfd4bbaa7a0b61087df84773bec8b5"],
  [128, 64, 4, "bac6fabb8d1e52a241737e5555b62628045499257307562d049d02c0efd7f5d9", "23ec559a060d6f0f13635799d9e1805164891f0cd77ac500edda928a032216c2"],
  [128, 64, 12, "77810c55aba8de429f91f9c00222d897d4458e9a78659aa28d440136231765d6", "e4dd5bae308b2fecfc0b4007e8313431730972185a058b28281bb83f874f5f93"]
] as const) for (const filter of ["varblur", "null"]) {
  it(`${filter} matches recorded ${width}x${height}/${count} frames and preserves timing`, async () => {
    const main = Buffer.alloc(width * height * count);
    const radius = Buffer.alloc(main.length);
    for (let t = 0; t < count; t++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const offset = (t * height + y) * width + x;
      main[offset] = filter === "varblur" ? 37 + 11 * t : (13 * x + 29 * y + 37 * t) % 256;
      radius[offset] = (61 * x + 17 * y + 43 * t) % 256;
    }
    const graph = filter === "varblur" ? "[0:v][1:v]varblur=min_r=0:max_r=8" : "[0:v]null";
    const output = await run(main, radius, width, height, `${graph},showinfo[out]`);
    assert.equal(output.result.exitCode, 0, output.stderr);
    assert.deepEqual(output.bytes, main);
    assert.equal(createHash("sha256").update(output.bytes).digest("hex"), filter === "varblur" ? filteredHash : nullHash);
    const lines = output.stderr.split("\n").filter(line => line.includes("pts_time:"));
    assert.equal(lines.length, count, output.stderr);
    for (const [index, line] of lines.entries()) {
      assert.equal(Number(line.split("pts_time:")[1]!.trim().split(" ")[0]), index / 4);
    }
  });
}

for (const fixture of cases) it(`matches recorded textured gray output with ${fixture.options}`, async () => {
  const main = Buffer.from(Array.from({ length: 96 }, (_, i) =>
    (13 * (i % 8) + 29 * (Math.floor(i / 8) % 6) + 37 * Math.floor(i / 48)) % 256));
  const radius = Buffer.from(Array.from({ length: 96 }, (_, i) =>
    (3 * (i % 8) + 5 * (Math.floor(i / 8) % 6) + 7 * Math.floor(i / 48)) % 33));
  const output = await run(main, radius, 8, 6, `[0:v][1:v]varblur=${fixture.options}[out]`);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.hex);
});

it("uses pad order and retains downstream filtering", async () => {
  const radius = Buffer.from([0, 10, 200, 255, 255, 200, 10, 0]);
  const output = await run(radius, Buffer.from([37, 37, 37, 37, 48, 48, 48, 48]), 2, 2,
    "[1:v:0][0:v:0]varblur,select='eq(n,1)'[out]");
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.deepEqual(output.bytes, Buffer.alloc(4, 48));
});

for (const [graph, message] of [
  ["[0:v]varblur[out]", "two video inputs"],
  ["[0:v][2:v]varblur[out]", "unavailable"],
  ["[0:v][1:v]varblur[wrong]", "mapped exactly once"],
  ["[0:v][1:v]varblur=min_r=-1[out]", "min_r"],
  ["[0:v][1:v]varblur=min_r=255[out]", "min_r"],
  ["[0:v][1:v]varblur=max_r=0[out]", "max_r"],
  ["[0:v][1:v]varblur=max_r=256[out]", "max_r"],
  ["[0:v][1:v]varblur=max_r=NaN[out]", "max_r"],
  ["[0:v][1:v]varblur=planes=16[out]", "planes"],
  ["[0:v][1:v]varblur=unknown=1[out]", "option"]
]) it(`rejects invalid graph ${graph}`, async () => {
  const output = await run(Buffer.alloc(4, 37), Buffer.alloc(4), 2, 2, graph!);
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes(message!), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});

it("rejects unequal frame counts without replacing output", async () => {
  const output = await run(Buffer.alloc(8, 37), Buffer.alloc(4), 2, 2, "[0:v][1:v]varblur[out]");
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("matching frame counts"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});

it("accounts for scratch and output memory before replacing output", async () => {
  const output = await run(Buffer.alloc(8, 37), Buffer.alloc(8), 4, 2, "[0:v][1:v]varblur[out]", 120);
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("maxMemoryBytes"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});
