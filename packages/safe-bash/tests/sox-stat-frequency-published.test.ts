import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX reports stat -freq before statistics from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const channels of [
        [Float64Array.of(.25, 0, -.25, .125), Float64Array.of(.5, -.25, .25, -.125)],
        [new Float64Array(4)]
      ]) {
        const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        let retained = 0;
        const result = await createSoxCommand().execute({
          command: "sox", args: ["-D", "-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", "stat", "-freq"],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () { if (source === "-") yield input; })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } },
          memoryBudget: { reserve(bytes) {
            retained += bytes;
            return () => { retained -= bytes; };
          } }
        });
        const report = Buffer.concat(errors).toString();
        assert.equal(result.exitCode, 0, report);
        assert.equal(retained, 0);
        const lines = report.split("\n");
        assert.equal(lines[0], `0.000000  ${channels.length === 1 ? "0.000000" : "0.250000"}`);
        assert.equal(lines[1], `1.953125  ${channels.length === 1 ? "0.000000" : "0.250001"}`);
        assert.equal(lines[2047], `3998.046875  ${channels.length === 1 ? "0.000000" : "0.062502"}`);
        assert.equal(lines[2048], `Samples read:      ${String(channels.length * 4).padStart(12)}`);
        assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), decodePcm(input));
      }
    } finally {
      await fs.destroy();
    }
  });
}
