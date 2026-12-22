import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked against exact palette hits.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/paletteuse-tree.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string>; limits: Record<string, number> };
  expectedHex: string; stats: string;
}[];

for (const fixture of fixtures) it(`writes the recorded palette tree and pixels: ${fixture.case.name}`, async () => {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON(files);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.case.limits }), {
    command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expectedHex);
  const graph = volume.readFileSync("/stats", "utf8") as string;
  assert.equal(graph, fixture.stats);
  const nodes = graph.split("\n").filter(line => line.includes("fillcolor="));
  assert.equal(nodes.length, 64);
  assert.equal(graph.split("\n").filter(line => line.includes(" -> ")).length, 63);
  const colors = new Set(nodes.map(line => line.split('fillcolor="#')[1]!.slice(0, 6)));
  for (const r of [0, 85, 170, 255]) for (const g of [0, 85, 170, 255]) for (const b of [0, 85, 170, 255]) {
    assert.ok(colors.has([r, g, b].map(value => value.toString(16).padStart(2, "0")).join("").toUpperCase()));
  }
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
});
