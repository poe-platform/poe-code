import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

async function report(channels: Float64Array[], source = "/in.wav", options: string[] = []) {
  const pcm = { sampleRate: 8000, channels };
  const input = encodeWav(pcm, { bitsPerSample: 16 });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox",
      args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", "stats", ...options],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {
        if (source === "-") {
          yield input.subarray(0, 47);
          yield input.subarray(47);
        }
      })(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    const stderr = Buffer.concat(errors).toString();
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), pcm);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    return stderr.split("\n");
  } finally {
    await fs.destroy();
  }
}

// SoX 14.4.2 lsx_sigfigs3 rounds to three significant digits (ties to even)
// before choosing the SI suffix and decimal places.
for (const [frames, expected] of [
  [999, "999"], [1000, "1.00k"], [1005, "1.00k"], [1015, "1.02k"],
  [9995, "10.0k"], [9999, "10.0k"], [10000, "10.0k"], [10050, "10.0k"]
] as const) {
  test(`bundled SoX stats formats ${frames} samples and peaks as ${expected}`, async () => {
    const rows = await report([Float64Array.from({ length: frames }, (_, i) => i % 2 ? .25 : -.25)]);
    assert.equal(rows.find(row => row.startsWith("Num samples")), `Num samples${expected.padStart(9)}`);
    assert.equal(rows.find(row => row.startsWith("Pk count")), `Pk count   ${expected.padStart(9)}`);
  });
}

for (const source of ["/in.wav", "-"]) {
  for (const options of [[], ["-w", "0.01"]]) {
    test(`bundled SoX stats preserves stereo count columns from ${source} with ${options.length ? "short" : "default"} window`, async () => {
      const rows = await report([
        Float64Array.from({ length: 10050 }, (_, i) => i % 2 ? .25 : -.25),
        Float64Array.from({ length: 10050 }, (_, i) => i >= 1015 ? 0 : i % 2 ? .25 : -.25)
      ], source, options);
      assert.equal(rows[0], "             Overall     Left      Right");
      assert.equal(rows.find(row => row.startsWith("Num samples")), "Num samples    10.0k");
      assert.equal(rows.find(row => row.startsWith("Pk count")), "Pk count       5.53k     10.0k     1.02k");
    });
  }
}
