import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

// SoX 14.4.2 sox.c: a guarded copy without gain-changing effects is unchanged.
// This fixture does not establish headroom/reclaim parity for effect chains.
for (const option of ["--guard", "-G"]) {
  test(`published SoX ${option} preserves PCM16 without normalizing`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    try {
      const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
      const input = encodeWav(pcm, { bitsPerSample: 16 });
      await writeFuseFile(fs, "/in.wav", input);
      const result = await shell.exec(`sox ${option} in.wav out.wav`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const output = await readFuseFile(fs, "/out.wav");
      assert.deepEqual(decodePcm(output), pcm);
      const stream = parseAudio(output).streams[0]!;
      assert.equal(stream.codec, "pcm");
      assert.equal(stream.bitsPerSample, 16);
      assert.equal(stream.samples, 4);
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      const control = await shell.exec("sox in.wav copy.wav");
      assert.equal(control.exitCode, 0, control.stderr);
      assert.deepEqual(await readFuseFile(fs, "/copy.wav"), output);
      const help = await shell.exec("sox --help");
      assert.equal(help.exitCode, 0, help.stderr);
      assert.ok(help.stdout.includes("Usage summary:"));
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

for (const [limit, error] of [
  ["maxInputBytes", "input limit exceeded"],
  ["maxFileBytes", "file write limit exceeded"]
] as const) {
  test(`published SoX --guard preserves ${limit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits: { [limit]: 1 } }));
    try {
      const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] }, { bitsPerSample: 16 });
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      const result = await shell.exec("sox --guard in.wav out.wav");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(error), result.stderr);
      if (limit === "maxInputBytes") assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous);
      else assert.ok((await readFuseFile(fs, "/out.wav")).length <= 1);
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
