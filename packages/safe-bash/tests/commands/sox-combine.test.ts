import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX mixes a pipeline and splits its result through effect chains", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const first = encodeWav({ sampleRate: 8000, channels: [new Float64Array([0.25, -0.25, 0.5, 0.25])] });
    const second = encodeWav({ sampleRate: 8000, channels: [new Float64Array([0.5, 0.25])] });
    await writeFuseFile(fs, "/a.wav", first);
    await writeFuseFile(fs, "/b.wav", second);
    const result = await shell.exec(
      "sox a.wav -t wav - | sox -D -m -t wav - b.wav -t wav - > mix.wav; sox mix.wav clip%2n.wav trim 0 2s : newfile : restart"
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual([...decodePcm(await readFuseFile(fs, "/clip01.wav")).channels[0]!], [0.375, 0]);
    assert.deepEqual([...decodePcm(await readFuseFile(fs, "/clip02.wav")).channels[0]!], [0.25, 0.125]);
    await assert.rejects(resolveFusePath(fs, "/clip03.wav"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/a.wav"), first);
    assert.deepEqual(await readFuseFile(fs, "/b.wav"), second);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published SoX scopes input volume while merging and preserves output on invalid gain", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const first = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0.25, -0.25, 0.5)] });
    const second = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0.5, 0.25)] });
    await writeFuseFile(fs, "/a.wav", first);
    await writeFuseFile(fs, "/b.wav", second);
    const result = await shell.exec("sox -D -M -v -0.5 a.wav b.wav merged.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const merged = await readFuseFile(fs, "/merged.wav");
    assert.deepEqual(decodePcm(merged), {
      sampleRate: 8000,
      channels: [Float64Array.of(-0.125, 0.125, -0.25), Float64Array.of(0.5, 0.25, 0)]
    });

    const rejected = await shell.exec("sox -D -M -v invalid a.wav b.wav merged.wav");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.ok(rejected.stderr.includes("is not a number"));
    assert.deepEqual(await readFuseFile(fs, "/merged.wav"), merged);
    assert.deepEqual(await readFuseFile(fs, "/a.wav"), first);
    assert.deepEqual(await readFuseFile(fs, "/b.wav"), second);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
