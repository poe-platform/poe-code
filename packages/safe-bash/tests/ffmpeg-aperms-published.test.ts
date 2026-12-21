import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(length: number, filter: string, graph = false, format = "s16le") {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = Buffer.alloc(length * 4);
    for (let i = 0; i < length; i++) {
      input.writeInt16LE((i % 7 - 3) * 256, i * 4);
      input.writeInt16LE((i % 11 - 5) * 128, i * 4 + 2);
    }
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peakReserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", format, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(checks > 1);
    assert.ok(peakReserved > 0);
    assert.equal(reserved, 0);
    return { input, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

// Recorded FFmpeg behavior: permission changes preserve samples and allow a
// downstream writable-frame filter to apply exact half gain to these even integers.
for (const length of [65, 257, 1025]) {
  it(`bundled aperms toggle permits downstream half gain on ${length} stereo samples`, async () => {
    const { input, output } = await run(length, "asetnsamples=n=32:p=0,aperms=mode=toggle,volume=0.5:precision=double");
    const expected = Buffer.alloc(input.length);
    for (let offset = 0; offset < expected.length; offset += 2) {
      expected.writeInt16LE(input.readInt16LE(offset) / 2, offset);
    }
    assert.deepEqual(output, expected);
  });
}

it("bundled aperms preserves PCM in every permission mode and supports named complex graphs", async () => {
  for (const mode of ["none", "ro", "rw", "toggle", "random"]) {
    const { input, output } = await run(65, `asetnsamples=32:0,aperms@permission=mode=${mode}:seed=42`, true);
    assert.deepEqual(output, input);
  }
});

it("bundled aperms retains frame boundaries and timestamps with timeline enable", async () => {
  const prefix = "asetnsamples=32:0,asetpts=PTS+44100";
  const control = await run(65, prefix, true, "framecrc");
  const actual = await run(65, `${prefix},aperms=mode=toggle:enable='gte(n,1)'`, true, "framecrc");
  assert.deepEqual(actual.output, control.output);
  const frames = actual.output.toString().trim().split("\n").filter(line => !line.startsWith("#"));
  assert.deepEqual(frames.map(line => line.split(",").slice(1, 4).map(Number)), [
    [44100, 44100, 32], [44132, 44132, 32], [44164, 44164, 1]
  ]);
});
