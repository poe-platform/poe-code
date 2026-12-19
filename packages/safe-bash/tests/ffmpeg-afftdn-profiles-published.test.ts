import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled afftdn selects vinyl and shellac profiles through both option and value aliases", async () => {
  const input = Buffer.alloc(16000);
  for (let i = 0; i < 8000; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  const render = async (options: string) => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let diagnostic = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1",
          "-i", "/in", "-af", `afftdn=nf=-35${options}`, "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, `${options}: ${diagnostic}`);
      assert.equal(diagnostic, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      return output;
    } finally {
      await fs.destroy();
    }
  };
  const white = await render("");
  assert.deepEqual(await render(":noise_type=white"), white);
  assert.deepEqual(await render(":nt=w"), white);
  let previous = white;
  // Recorded @ffmpeg/core 0.12.10 PCM samples at 400 + 500*i. Allow one
  // PCM unit for FFT rounding differences between upstream builds.
  for (const [name, alias, samples] of [
    ["vinyl", "v", [2872, -2304, 2339, -3117, 3200, -2296, 2398, -2896,
      3573, -3708, 2743, -2602, 3425, -3334, 3020, -2130]],
    ["shellac", "s", [2983, -2419, 2381, -3245, 3319, -2315, 2469, -2939,
      3642, -3824, 2800, -2674, 3593, -3475, 3148, -2233]]
  ] as const) {
    const output = await render(`:noise_type=${name}`);
    assert.notDeepEqual(output, white);
    assert.notDeepEqual(output, previous);
    for (const [i, expected] of samples.entries()) {
      const actual = output.readInt16LE((400 + 500 * i) * 2);
      assert.ok(Math.abs(actual - expected) <= 1, `${name} sample ${400 + 500 * i}: ${actual} != ${expected}`);
    }
    for (const options of [`:nt=${name}`, `:noise_type=${alias}`, `:nt=${alias}`]) {
      assert.deepEqual(await render(options), output, options);
    }
    previous = output;
  }
});
