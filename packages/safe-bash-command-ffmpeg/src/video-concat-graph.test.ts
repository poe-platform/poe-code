import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

const values = [20, 40, 60, 80, 100, 120];
const splitTrim = "[0:v]split[a][b];[a]trim=end_frame=3,setpts=PTS-STARTPTS[x];[b]trim=start_frame=3,setpts=PTS-STARTPTS[y];";
const cases: [string, string, number[]][] = [
  ["repeated split branches", "[0:v]split[a][b];[a][b]concat=n=2:v=1:a=0[out]", [...values, ...values]],
  ["downstream reverse", "[0:v]concat=n=1:v=1:a=0,reverse[out]", [...values].reverse()],
  ["upstream branch reverse", `${splitTrim}[y]reverse[r];[x][r]concat=n=2:v=1:a=0[out]`, [20, 40, 60, 120, 100, 80]],
  ["downstream reverse after trimmed branches", `${splitTrim}[x][y]concat=n=2:v=1:a=0,reverse[out]`, [...values].reverse()],
  ["declared pad order", `${splitTrim}[y][x]concat=n=2:v=1:a=0[out]`, [80, 100, 120, 20, 40, 60]],
  ["linked downstream reverse", `${splitTrim}[x][y]concat=n=2:v=1:a=0[joined];[joined]reverse[out]`, [...values].reverse()],
  ["shortened split branches", "[0:v]split[a][b];[a]trim=end_frame=2,setpts=PTS-STARTPTS[x];[b]trim=start_frame=4,setpts=PTS-STARTPTS[y];[x][y]concat=n=2:v=1:a=0[out]", [20, 40, 100, 120]],
  ["repeated direct input", "[0:v][0:v]concat=n=2:v=1:a=0[out]", [...values, ...values]],
  ["reverse control", "[0:v]reverse[out]", [...values].reverse()],
  ["trim control", "[0:v]trim=end_frame=3[out]", values.slice(0, 3)],
  ["select control", "[0:v]select=1[out]", values],
  ["fps control", "[0:v]fps=5[out]", values]
];

async function run(graph: string, format: string, inputCount = 1) {
  const volume = Volume.fromJSON({ "/input.gray": Buffer.from(values.flatMap(value => [value, value, value, value])) });
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", ...Array.from({ length: inputCount }, () =>
      ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-framerate", "5", "-i", "/input.gray"]).flat(),
      "-filter_complex", graph, "-map", "[out]",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", format, "pipe:1"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return Buffer.concat(stdout);
}

for (const [name, graph, expected] of cases) {
  it(`video graph preserves pixels and presentation data: ${name}`, async () => {
    const raw = await run(graph, "rawvideo");
    assert.deepEqual(raw, Buffer.from(expected.flatMap(value => [value, value, value, value])));
    const checksum = (await run(graph, "framemd5")).toString();
    assert.ok(checksum.includes("#tb 0: 1/5"), checksum);
    const rows = checksum.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").map(value => value.trim()));
    assert.deepEqual(rows, expected.map((value, index) => ["0", String(index), String(index), "1", "4",
      createHash("md5").update(Buffer.alloc(4, value)).digest("hex")]));
  });
}

for (const unsafe of [0, 1]) {
  it(`adopts a known SAR from a transformed concat branch with unsafe=${unsafe}`, async () => {
    const output = (await run(`[1:v]setsar=2[s];[0:v][s]concat=n=2:v=1:a=0:unsafe=${unsafe}[out]`, "framemd5", 2)).toString();
    assert.ok(output.includes("#sar 0: 2/1"), output);
    assert.ok(output.includes("#dimensions 0: 2x2"), output);
    assert.equal(output.split("\n").filter(line => line && !line.startsWith("#")).length, 12);
  });
}

it("retains a downstream SAR transform after concat", async () => {
  const output = (await run("[0:v]concat=n=1:v=1:a=0,setsar=3/2[out]", "framemd5")).toString();
  assert.ok(output.includes("#sar 0: 3/2"), output);
});

it("preserves direct two-input concat", async () => {
  const output = await run("[0:v][1:v]concat=n=2:v=1:a=0[out]", "rawvideo", 2);
  assert.deepEqual(output, Buffer.from([...values, ...values].flatMap(value => [value, value, value, value])));
});
