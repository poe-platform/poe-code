import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.alloc(4099 * 4);
for (let i = 0; i < 4099; i++) {
  input.writeInt16LE(Math.round(7000 * Math.sin(2 * Math.PI * 440 * i / 48000)), i * 4);
  input.writeInt16LE(Math.round(4000 * Math.cos(2 * Math.PI * 920 * i / 48000)), i * 4 + 2);
}

async function convert(filter: string, graph = false, options: string[] = []) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
      ...options, "-f", "s16le", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const key of ["isf", "in_sample_fmt"]) {
  for (const graph of [false, true]) {
    it(`retains negotiated input for ${key}=fltp (${graph ? "graph" : "simple"})`, async () => {
      const control = await convert("aresample=32000", graph);
      assert.equal(control.exitCode, 0, control.stderr);
      assert.equal(control.output.length, 10932);
      const result = await convert(`aresample=32000:${key}=fltp`, graph);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, control.output);
    });
  }
  for (const value of ["bad", "s24", "fltp=1"]) {
    it(`rejects invalid input format ${key}=${value} without replacing output`, async () => {
      const result = await convert(`aresample=32000:${key}=${value}`);
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.output.toString(), "KEEP");
      assert.ok(result.stderr.includes("sample format"), result.stderr);
    });
  }
}

it("accepts packed and planar input formats without changing negotiated samples", async () => {
  const control = await convert("aresample=32000");
  assert.equal(control.exitCode, 0, control.stderr);
  for (const format of ["u8", "u8p", "s16", "s16p", "s32", "s32p", "s64", "s64p", "flt", "fltp", "dbl", "dblp"]) {
    const result = await convert(`aresample=32000:isf=${format}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, control.output, format);
  }
});

it("keeps input sample format separate from internal resampling precision", async () => {
  const control = await convert("aresample=32000:tsf=dblp");
  assert.equal(control.exitCode, 0, control.stderr);
  const result = await convert("aresample=32000:tsf=dblp:isf=fltp");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, control.output);
});

it("negotiates the output rate with only an input sample-format option", async () => {
  const control = await convert("aresample", false, ["-ar", "32000"]);
  assert.equal(control.exitCode, 0, control.stderr);
  assert.equal(control.output.length, 10932);
  const result = await convert("aresample=in_sample_fmt=fltp", false, ["-ar", "32000"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, control.output);
});
