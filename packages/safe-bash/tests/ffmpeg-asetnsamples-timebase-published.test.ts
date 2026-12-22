import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(input: Buffer, rate: number, filter: string, format: string, graph = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-c:a", "pcm_s16le", "-f", format, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

// FFmpeg 7.0.2 recordings: each 37-sample consumption advances the link by
// one whole millisecond. Rescale that integer clock once for each packet.
for (const rate of [44100, 48000]) {
  for (const length of [1295, 1296, 1332]) {
    test(`bundled asetnsamples preserves millisecond ticks at ${rate} Hz over ${length} samples`, async () => {
      const input = Buffer.alloc(length * 2);
      const filter = "asettb=1/1000,asetnsamples=37:0";
      const output = await run(input, rate, filter, "framecrc");
      const packets = output.toString().trim().split("\n").filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim()));
      assert.deepEqual(packets, Array.from({ length: Math.ceil(length / 37) }, (_, i) => {
        const pts = Math.floor((i * rate + 500) / 1000);
        const samples = Math.min(37, length - i * 37);
        return ["0", String(pts), String(pts), String(samples), String(samples * 2), "0x00000000"];
      }));
      assert.deepEqual(await run(input, rate, filter, "s16le"), input);
    });
  }
}

// Recorded split-frame and negative-time controls distinguish rounding each
// consumption from rounding the total consumed sample count.
for (const graph of [false, true]) {
  for (const [size, timeBase, offset, pts] of [
    [4, 500, "", [0, 4, 6, 10]],
    [4, 1000, "", [0, 3, 6, 9]],
    [11, 500, "", [0, 4, 8, 12]],
    [11, 500, "asetpts=PTS-10,", [-10, -6, -2, 2]]
  ] as const) {
    test(`bundled asetnsamples rounds each consumption (${size}, 1/${timeBase}, ${offset}, graph ${graph})`, async () => {
      const input = Buffer.alloc(22);
      for (let i = 0; i < 11; i++) input.writeInt16LE((i + 1) * 100, i * 2);
      const filter = `asetnsamples=n=${size}:p=0,${offset}asettb=1/${timeBase},asetnsamples=n=3:p=0`;
      const output = await run(input, 1000, filter, "framecrc", graph);
      const packets = output.toString().trim().split("\n").filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim()));
      assert.deepEqual(packets, pts.map((timestamp, i) => [
        "0", String(timestamp), String(timestamp), String(i === 3 ? 2 : 3), String(i === 3 ? 4 : 6),
        ["0x05d10159", "0x07ea01e0", "0x06060168", "0x0445013b"][i]
      ]));
      assert.deepEqual(await run(input, 1000, filter, "s16le", graph), input);
    });
  }
}
