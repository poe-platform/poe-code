import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg honors both afftdn adaptivity names after the first frame", async () => {
  const input = Buffer.alloc(16000);
  for (let i = 0; i < 8000; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  // Recorded @ffmpeg/core 0.12.10 PCM16, every 250th sample of the 8000 Hz output.
  // Allow one PCM unit for FFT rounding differences between target versions.
  const reference = [0, 3341, -2363, -2657, 2304, 2694, -3129, -3217,
    3124, 3700, -2313, -3764, 2342, 2941, -2937, -2905,
    3350, 3677, -3394, -3627, 2599, 3152, -2492, -2669,
    3464, 2632, -3270, -3434, 2811, 3562, -2304, -2591];
  const outputs: Buffer[] = [];
  for (const option of ["", ":adaptivity=0.25", ":ad=0.25", ":ad=0", ":ad=1", ":ad=0.5"]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `afftdn=nf=-35${option}`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      outputs.push(output);
      if (option.endsWith("=0.25")) {
        for (const [i, expected] of reference.entries()) {
          assert.ok(Math.abs(output.readInt16LE(i * 500) - expected) <= 1, `${option}, sample ${i * 250}`);
        }
      }
    } finally {
      await fs.destroy();
    }
  }
  const [control, adapted, alias, minimum, maximum, defaultRatio] = outputs;
  assert.deepEqual(adapted, alias);
  assert.deepEqual(control, defaultRatio);
  for (const output of [adapted!, minimum!, maximum!]) {
    assert.notDeepEqual(output, control);
    // The first 100-sample frame always uses ratio 1, regardless of the option.
    assert.deepEqual(output.subarray(0, 200), control!.subarray(0, 200));
  }
  assert.notDeepEqual(minimum, maximum);
});
