import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX rounds between gain effects from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = encodeWav({
      sampleRate: 8000,
      channels: [Float64Array.from([1, -1, 2, -2], sample => sample / 32768)]
    }, { bitsPerSample: 16 });
    try {
      await writeFuseFile(fs, "/in.wav", input);
      for (const [db, expected] of [
        [60, [66000, -66000, 131000, -131000]],
        [110, [0, 0, 0, 0]]
      ] as const) {
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox",
          args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav",
            "gain", String(-db), "gain", String(db)],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () { if (source === "-") yield input; })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.deepEqual(Array.from(pcm.channels[0]!, sample => sample * 2 ** 31), expected);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}
