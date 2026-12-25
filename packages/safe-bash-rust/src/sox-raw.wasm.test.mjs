import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

// All signed PCM16 values, interleaved as stereo; includes every byte value.
const data = Buffer.alloc(65536 * 2);
for (let i = 0; i < 65536; i++) data.writeInt16LE(i - 32768, i * 2);
const wav = Buffer.alloc(44 + data.length);
wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(32000, 28);
wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
wav.write("data", 36); wav.writeUInt32LE(data.length, 40); data.copy(wav, 44);

test("SoX wasm32 copies unchanged PCM16 within a byte-sized working budget", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true, files: {"/tone.wav": wav}});
  try {
    for (const input of ["tone.wav", "- < tone.wav"]) {
      const result = await shell.exec(`sox ${input} -t raw -`, {
        limits: {maxMemoryBytes: wav.length * 6},
      });
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.deepEqual(Buffer.from(result.stdoutBytes), data);
    }
    const transformed = await shell.exec("sox tone.wav -t raw - trim 0 1s reverse");
    assert.deepEqual([transformed.exitCode, transformed.stderr], [0, ""]);
    assert.deepEqual(Buffer.from(transformed.stdoutBytes), data.subarray(0, 4));
    await assert.rejects(
      shell.exec("sox tone.wav -t raw -", {limits: {maxOutputBytes: data.length - 1}}),
      {name: "ShellLimitError", limit: "maxOutputBytes"},
    );
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
