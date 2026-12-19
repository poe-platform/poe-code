import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled afftdn tracks the residual floor through both aliases and preserves fixed reduction when disabled", async () => {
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
  const fixed = await render("");
  const tracked = await render(":track_residual=1");
  assert.notDeepEqual(tracked, fixed);
  assert.deepEqual(await render(":tr=1"), tracked);
  for (const option of ["track_residual", "tr"]) {
    assert.deepEqual(await render(`:${option}=0`), fixed);
  }
  // Independent @ffmpeg/core 0.12.10 recordings at sample 400 + 500*i.
  // Upstream FFT implementations can differ by one signed PCM16 unit.
  const expected = [2652, -2277, 2234, -2989, 3181, -2193, 2195, -2775,
    3345, -3575, 2631, -2391, 3288, -3321, 2873, -2066];
  for (const [i, sample] of expected.entries()) {
    const actual = tracked.readInt16LE((400 + 500 * i) * 2);
    assert.ok(Math.abs(actual - sample) <= 1, `sample ${400 + 500 * i}: ${actual} != ${sample}`);
  }
  // Tracking derives reduction from the residual floor, overriding fixed nr.
  assert.deepEqual(await render(":tr=1:nr=1"), tracked);
  assert.ok(!(await render(":tr=1:rf=-30")).equals(tracked), "changing the residual floor changes the output");
});
