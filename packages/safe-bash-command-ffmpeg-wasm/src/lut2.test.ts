import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

const x = [7, 250, 101, 128, 200, 0, 255, 63];
const y = [250, 7, 101, 127, 100, 255, 0, 64];
// Exact sample models from the FFmpeg n7.0.2 lut2 reference.
const sum = [257, 257, 202, 255, 300, 255, 255, 127];
const maximum = [250, 250, 101, 128, 200, 255, 255, 64];

async function run(graph: string, format = "gray", outputFormat = format, container = "rawvideo") {
  const first = Buffer.from(format === "yuv444p" ? [...x, ...y, ...x, ...y, ...x, ...y] : [...x, ...y]);
  const second = Buffer.from(format === "yuv444p" ? [...y, ...x, ...y, ...x, ...y, ...x] : [...y, ...x]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a", first);
    await writeFuseFile(fs, "/b", second);
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-y", "-v", "error", ...["/a", "/b"].flatMap(path => ["-f", "rawvideo", "-pix_fmt", format,
        "-s", "4x2", "-r", "5", "-i", path]), "-filter_complex", graph, "-map", "[out]",
      "-fps_mode", "passthrough", "-pix_fmt", outputFormat, "-f", container, "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), second);
    return { ...result, stderr, output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out")) : Buffer.alloc(0) };
  } finally { await fs.destroy(); }
}

for (const [filter, frames, depth] of [
  ["lut2", [x, y], 8],
  ["lut2=c0=y", [y, x], 8],
  ["lut2=c0=x+y", [sum.map(v => Math.min(255, v)), sum.map(v => Math.min(255, v))], 8],
  ["lut2=c0=x+y:d=16", [sum, sum], 16],
  ["lut2=c0='max(x,y)'", [maximum, maximum], 8],
  ["lut2=c0=x-y", [[0, 243, 0, 1, 100, 0, 255, 0], [243, 0, 0, 0, 0, 255, 0, 1]], 8],
  ["lut2=c0=bdx+bdy+w+h", [Array(8).fill(22), Array(8).fill(22)], 8]
] as const) {
  it(`preserves exact samples and timing for ${filter}`, async () => {
    const expected = frames.map(values => {
      if (depth === 8) return Buffer.from(values);
      const bytes = Buffer.alloc(values.length * 2);
      values.forEach((value, index) => bytes.writeUInt16LE(value, index * 2));
      return bytes;
    });
    for (const container of ["rawvideo", "framehash"]) {
      const result = await run(`[0:v][1:v]${filter}[out]`, "gray", depth === 8 ? "gray" : "gray16le", container);
      assert.equal(result.exitCode, 0, result.stderr);
      if (container === "rawvideo") assert.deepEqual(result.output, Buffer.concat(expected));
      else {
        const lines = result.output.toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/5"));
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(part => part.trim())),
          expected.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
            createHash("sha256").update(frame).digest("hex")]));
      }
    }
  });
}

it("replaces only the requested YUV plane and keeps default components exact", async () => {
  const result = await run("[0:v][1:v]lut2=c1=y[out]", "yuv444p");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from([...x, ...x, ...x, ...y, ...y, ...y]));
});

it("honors input labels and downstream filters", async () => {
  const result = await run("[1:v][0:v]lut2=c0=x,null[out]");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from([...y, ...x]));
});

it("preserves 16-bit YUV sums and unscaled component defaults", async () => {
  const result = await run("[0:v][1:v]lut2=c1=x+y:d=16[out]", "yuv444p", "yuv444p16le");
  assert.equal(result.exitCode, 0, result.stderr);
  const values = [...x, ...sum, ...x, ...y, ...sum, ...y];
  const expected = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => expected.writeUInt16LE(value, index * 2));
  assert.deepEqual(result.output, expected);
});
