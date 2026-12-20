import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

async function mix(filters: string[], channels: number, segments: readonly (readonly [number, number])[]) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const input = Buffer.alloc(37 * channels * 8);
    for (let frame = 0; frame < 37; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        input.writeDoubleLE(0.125 * (channel + 1), (frame * channels + channel) * 8);
      }
    }
    await writeFuseFile(fs, "/in", input);
    const graph = `[0:a]${filters.join(",")},asplit=2[a][b];[b]volume=3:precision=double[y];` +
      "[a][y]amix=inputs=2:duration=shortest:dropout_transition=0[o]";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-filter_complex", graph, "-map", "[o]", "-f", "f64le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.alloc(input.length);
    let offset = 0;
    for (const [frames, value] of segments) {
      for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++, offset += 8) {
          expected.writeDoubleLE(value * (channel + 1), offset);
        }
      }
    }
    assert.equal(offset, expected.length);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
  } finally {
    await fs.destroy();
  }
}

// Exact dyadic samples recorded with FFmpeg 5.1.4. Events at samples 5.5,
// 13.5 and 24.5 take effect at the next sender frame, not at their nominal time.
for (const channels of [1, 2]) {
  for (const [packet, frames] of [[3, [6, 9, 12, 10]], [5, [10, 5, 10, 12]], [7, [7, 7, 14, 9]]] as const) {
    for (const [name, actions, levels] of [
      ["weights", ["weights 1|3", "weights 3|1", "weights 0|1"], [0.25, 0.3125, 0.1875, 0.375]],
      ["normalize", ["normalize 0", "normalize 1", "normalize 0"], [0.25, 0.5, 0.25, 0.5]],
      ["interleaved", ["weights 1|3", "normalize 0", "weights 3|1"], [0.25, 0.3125, 1.25, 0.75]]
    ] as const) {
      test(`amix delivers ${name} changes on ${packet}-sample frames (${channels} channels)`, async () => {
        const commands = actions.map((action, index) =>
          `asendcmd=c='${[0.0006875, 0.0016875, 0.0030625][index]} amix ${action}'`);
        await mix([`asetnsamples=n=${packet}:p=0`, ...commands], channels,
          frames.map((count, index) => [count, levels[index]!]));
      });
    }
    test(`amix keeps static options on ${packet}-sample frames (${channels} channels)`, async () => {
      await mix([`asetnsamples=n=${packet}:p=0`], channels, [[37, 0.25]]);
    });
  }
}

for (const [action, value] of [["weights 1|3", 0.3125], ["normalize 0", 0.5]] as const) {
  for (const [time, before] of [[0, 0], [0.0006875, 6]] as const) {
    test(`amix applies a single ${action} command at ${time}`, async () => {
      await mix(["asetnsamples=n=3:p=0", `asendcmd=c='${time} amix ${action}'`], 1,
        [[before, 0.25], [37 - before, value]]);
    });
  }
  test(`amix applies prebuffered ${action} before output starts`, async () => {
    // areverse consumes every upstream frame before delivering any mixer input.
    await mix(["asetnsamples=n=3:p=0", `asendcmd=c='0.0006875 amix ${action}'`, "areverse"], 1,
      [[37, value]]);
  });
}
