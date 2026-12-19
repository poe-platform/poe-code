import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 Wasm outputs, qualified against n7.0.2 vf_gradfun.c.
// These smooth 32x24 planes avoid signed-16 delta overflow and odd-height edges.
const frame = Buffer.from(Array.from({ length: 3 * 768 }, (_, i) =>
  70 + 2 * Math.floor((i % 768 % 32) / 3) + Math.floor((i % 768) / 32 / 5) + Math.floor(i / 768) * 11));
const references = [
  ["5:4", [
    "01945a5dfc269ed6c91a0c68aae958922bd0cccf0748fe1952ceee1ba5eb84af",
    "9a2fb1302a0d784339ab9274ae49c36e0696313905e836386b45405af67aa97c",
    "06bd83b5e9ef58ca8853ff691f1c5cd55c7d7f47b04b6b51b18c399556445675"
  ]],
  ["1.2:6", [
    "6c97fd4f68aea9d36b9ca9c1f363609f520f529d5fa47e22552034f7738b16a2",
    "a9f1166c6bcdf1d98b6c195502c60775e55dc3cdd8f519641babaf42077d3b5f",
    "f993b42f9642445ab965426e3dda38776e6f8fb7e4a4294f2a81d33e49df5a5f"
  ]]
] as const;

async function render(filter: string, graph: boolean, input = frame) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrp",
        "-video_size", "32x24", "-framerate", "1", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
        "-pix_fmt", "gbrp", "-bitexact", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    return output;
  } finally {
    await fs.destroy();
  }
}

for (const graph of [false, true]) {
  for (const [options, hashes] of references) {
    test(`bundled gradfun=${options} independently filters G/B/R (${graph ? "graph" : "simple"})`, async () => {
      const output = await render(`gradfun=${options}`, graph);
      for (const [plane, hash] of hashes.entries()) {
        const start = plane * 768;
        const pixels = output.subarray(start, start + 768);
        assert.equal(createHash("sha256").update(pixels).digest("hex"), hash, `plane ${plane}`);
        assert.notDeepEqual(pixels, frame.subarray(start, start + 768));
      }
    });
  }

  for (const filter of ["null", "gradfun=5:4:enable=0", "gradfun=5:32"]) {
    test(`bundled ${filter} preserves every GBRP sample (${graph ? "graph" : "simple"})`, async () => {
      assert.deepEqual(await render(filter, graph), frame);
    });
  }

  test(`bundled gradfun selects GBRP frames on the timeline (${graph ? "graph" : "simple"})`, async () => {
    const input = Buffer.concat([frame, frame, frame]);
    const output = await render("gradfun=5:4:enable='eq(n,1)'", graph, input);
    assert.deepEqual(output.subarray(0, frame.length), frame);
    assert.deepEqual(output.subarray(2 * frame.length), frame);
    for (const [plane, hash] of references[0][1].entries()) {
      const start = frame.length + plane * 768;
      assert.equal(createHash("sha256").update(output.subarray(start, start + 768)).digest("hex"), hash);
    }
  });
}
