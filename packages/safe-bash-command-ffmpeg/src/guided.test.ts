import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: two distinct YUV444P inputs, two frames at 4 fps.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/guided.json.gz", import.meta.url))).toString()) as {
  size: string; inputs: string[]; cases: { graph: string; hex: string }[];
}[];

async function run(size: string, inputs: string[], graph: string) {
  const files = Object.fromEntries(inputs.map((hex, i) => [`/${i}`, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-y", ...inputs.flatMap((_, i) => [
      "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", size, "-framerate", "4", "-i", `/${i}`
    ]), "-filter_complex", graph, "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
    "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, hex: (volume.readFileSync("/out") as Buffer).toString("hex") };
}

for (const fixture of fixtures) for (const test of fixture.cases) {
  it(`matches recorded ${fixture.size} ${test.graph} for both frames`, async () => {
    const output = await run(fixture.size, fixture.inputs, test.graph);
    assert.equal(output.result.exitCode, 0, output.stderr);
    assert.equal(output.hex, test.hex);
  });
}

it("uses graph pad order and preserves downstream filters", async () => {
  const fixture = fixtures[0]!, test = fixture.cases[0]!;
  const output = await run(fixture.size, [...fixture.inputs].reverse(),
    test.graph.replace("[0:v][1:v]", "[1:v:0][0:v:0]").replace("[v]", ",select='eq(n,1)'[v]"));
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.hex, test.hex.slice(test.hex.length / 2));
});

for (const [graph, message] of [
  ["[0:v]guided=guidance=on[v]", "guidance"],
  ["[0:v][2:v]guided=guidance=on[v]", "unavailable"],
  ["[0:v][1:v]guided=guidance=on[wrong]", "mapped exactly once"],
  ["[0:v][1:v]guided=guidance=off[v]", "guidance"],
  ["[0:v][1:v]guided=guidance=on:radius=0[v]", "radius"],
  ["[0:v][1:v]guided=guidance=on:radius=21[v]", "radius"],
  ["[0:v][1:v]guided=guidance=on:eps=2[v]", "eps"],
  ["[0:v][1:v]guided=guidance=on:mode=2[v]", "mode"],
  ["[0:v][1:v]guided=guidance=on:sub=1[v]", "sub"],
  ["[0:v][1:v]guided=guidance=on:sub=65[v]", "sub"],
  ["[0:v][1:v]guided=guidance=on:planes=16[v]", "planes"],
  ["[0:v][1:v]guided=guidance=on:unknown=1[v]", "option"]
]) it(`rejects invalid graph ${graph}`, async () => {
  const fixture = fixtures[0]!;
  const output = await run(fixture.size, fixture.inputs, graph!);
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes(message!), output.stderr);
  assert.equal(Buffer.from(output.hex, "hex").toString(), "KEEP");
});

it("supports positional options with numeric modes", async () => {
  const fixture = fixtures[0]!;
  const output = await run(fixture.size, fixture.inputs, "[0:v][1:v]guided=4:0.001:1:2:1:1[v]");
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.hex, fixture.cases[2]!.hex);
});
