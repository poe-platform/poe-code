import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = [0.5, 1.5, 2.5, -1.5, -2.5, 2048, -4096, 8192, 16384, -16384, 0.75, -1.75, 2.75];
// FFmpeg 5.1.4 WASM, f64le output in PCM16 units after areverse.
const expected = [
  11, -7, 3, -32768, 32767, 32767, -16384, 8192, -10, -6, 10, 6, 2,
  5, -4, 1, -32768, 32767, 16384, -8192, 4096, -5, -3, 5, 3, 1,
  3, -2, 1, -16384, 16384, 8192, -4096, 2048, -2, -2, 2, 2, 0
];

for (const packet of [3, 7]) {
  for (const gain of [1, 0.5]) {
    it(`concat converts s32/double segments to s16 before downstream gain=${gain}, packets=${packet}`, async () => {
      const graph = `[0:a]asetnsamples=n=${packet}:p=0,asplit=3[a][b][c];` +
        "[a]volume=1:precision=double,aformat=sample_fmts=s16:channel_layouts=mono[x0];" +
        "[b]volume=2:precision=double,aformat=sample_fmts=s32:channel_layouts=mono[x1];" +
        "[c]volume=4:precision=double,aformat=sample_fmts=dbl:channel_layouts=mono[x2];" +
        `[x0][x1][x2]concat=n=3:v=0:a=1${gain === 1 ? "" : ",volume=0.5:precision=double"},areverse[out]`;
      assert.deepEqual(await run(graph), expected.map(value => value * gain / 32768));
    });
  }
  it(`concat retains an explicit double first segment, packets=${packet}`, async () => {
    const graph = `[0:a]asetnsamples=n=${packet}:p=0,asplit=2[a][b];` +
      "[a]aformat=sample_fmts=dbl[x0];[b]aformat=sample_fmts=s16[x1];" +
      "[x0][x1]concat=n=2:v=0:a=1,volume=0.5:precision=double,areverse[out]";
    assert.deepEqual(await run(graph), [
      ...expected.slice(-13), ...[...input].reverse()
    ].map(value => value / 65536));
  });
}

for (const selected of ["x", "y"]) {
  it(`concat negotiates each corresponding audio stream separately (${selected})`, async () => {
    const graph = "[0:a]asplit=4[a][b][c][d];" +
      "[a]aformat=sample_fmts=s16[a0];[b]aformat=sample_fmts=dbl[b0];" +
      "[c]aformat=sample_fmts=dbl[a1];[d]aformat=sample_fmts=s16[b1];" +
      "[a0][b0][a1][b1]concat=n=2:v=0:a=2[x][y];" +
      `[${selected}]areverse[out];[${selected === "x" ? "y" : "x"}]anullsink`;
    assert.deepEqual(await run(graph), [
      ...expected.slice(-13), ...(selected === "x" ? expected.slice(-13) : [...input].reverse())
    ].map(value => value / 32768));
  });
}

it("a later concat inherits the negotiated format of an earlier concat", async () => {
  const graph = "[0:a]asplit=3[a][b][c];[a]aformat=sample_fmts=s16[first];" +
    "[first][b]concat=n=2:v=0:a=1[joined];" +
    "[joined][c]concat=n=2:v=0:a=1,areverse[out]";
  assert.deepEqual(await run(graph), Array.from({ length: 3 }, () => expected.slice(-13)).flat()
    .map(value => value / 32768));
});

async function run(graph: string): Promise<number[]> {
  const fs = Volume.fromJSON({});
  const bytes = Buffer.alloc(input.length * 8);
  input.forEach((sample, index) => bytes.writeDoubleLE(sample / 32768, index * 8));
  fs.writeFileSync("/in", bytes);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-filter_complex", graph, "-map", "[out]", "-f", "f64le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(value: Uint8Array) { stderr += new TextDecoder().decode(value); } }
  } as never, fs);
  assert.equal(result.exitCode, 0, stderr);
  const output = fs.readFileSync("/out") as Buffer;
  return Array.from({ length: output.length / 8 }, (_, index) => output.readDoubleLE(index * 8));
}
