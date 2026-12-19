import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(input: Buffer, options: string, channels = 1) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-af", `afftdn=nf=-35${options}`, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, `${options}: ${diagnostic}`);
    assert.equal(diagnostic, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    return output;
  } finally {
    await fs.destroy();
  }
}

test("bundled afftdn accepts both noise-tracking names and leaves tracking disabled by default", async () => {
  const input = Buffer.alloc(16000);
  for (let i = 0; i < 8000; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  const control = await render(input, "");
  // Recorded PCM at 400 + 500*i; permit one unit of upstream FFT rounding.
  const reference = [2699, -2284, 2253, -3029, 3196, -2193, 2261, -2809,
    3385, -3578, 2660, -2437, 3392, -3335, 2909, -2106];
  for (const [i, expected] of reference.entries()) {
    assert.ok(Math.abs(control.readInt16LE((400 + 500 * i) * 2) - expected) <= 1);
  }
  // Independent @ffmpeg/core 0.12.10 recordings preserve this tonal control
  // with tracking enabled. Changing noise below exercises actual adaptation.
  for (const options of [":track_noise=1", ":tn=1", ":track_noise=0", ":tn=0"]) {
    assert.deepEqual(await render(input, options), control);
  }
});

test("bundled afftdn tracks changing noise independently for each unlinked channel", async () => {
  let seed = 1;
  const quiet = Buffer.alloc(32000), changing = Buffer.alloc(32000);
  for (let i = 0; i < 16000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2 ** 32 * 2 - 1;
    quiet.writeInt16LE(Math.round(noise * 100), i * 2);
    changing.writeInt16LE(Math.round(noise * (i < 8000 ? 100 : 5000)), i * 2);
  }
  const fixed = await render(changing, "");
  assert.deepEqual(await render(changing, ":track_noise=0"), fixed);
  const tracked = await render(changing, ":track_noise=1");
  assert.deepEqual(await render(changing, ":tn=1"), tracked);
  // Before the level change, both inputs have identical noise and tracking history.
  const quietTracked = await render(quiet, ":tn=1");
  assert.deepEqual(tracked.subarray(0, 16000), quietTracked.subarray(0, 16000));
  assert.notDeepEqual(tracked.subarray(24000), fixed.subarray(24000));
  const stereo = Buffer.alloc(changing.length * 2);
  for (let i = 0; i < 16000; i++) {
    stereo.writeInt16LE(changing.readInt16LE(i * 2), i * 4);
    stereo.writeInt16LE(quiet.readInt16LE(i * 2), i * 4 + 2);
  }
  const output = await render(stereo, ":tn=1:nl=none", 2);
  for (let i = 0; i < 16000; i++) {
    assert.equal(output.readInt16LE(i * 4), tracked.readInt16LE(i * 2));
    assert.equal(output.readInt16LE(i * 4 + 2), quietTracked.readInt16LE(i * 2));
  }
});
