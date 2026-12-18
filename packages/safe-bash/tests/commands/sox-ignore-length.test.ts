import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { streamCommands } from "../../src/commands/streams.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

test("published SoX ignores a short WAV data length in files and pipelines", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  shell.register(streamCommands().find(command => command.name === "cat")!);
  try {
    const samples = Float64Array.of(.25, .5, -.25, -.5);
    const input = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
    new DataView(input.buffer, input.byteOffset, input.byteLength).setUint32(40, 4, true);
    await writeFuseFile(fs, "/in.wav", input);
    for (const command of [
      "sox --ignore-length in.wav out.wav",
      "cat in.wav | sox --ignore-length -t wav - out.wav"
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/out.wav");
      assert.deepEqual(decodePcm(output), { sampleRate: 8, channels: [samples] });
      const stream = parseAudio(output).streams[0]!;
      assert.equal(stream.bitsPerSample, 16);
      assert.equal(stream.samples, 4);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
