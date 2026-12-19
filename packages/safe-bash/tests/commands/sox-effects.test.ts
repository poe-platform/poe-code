import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX effects run through the shell and preserve files on rejection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800).fill(0.25)] });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav out.wav gain -6.020599913279624 lowpass 1000 rate -h 4000 trim 50s 100s");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    const pcm = decodePcm(output);
    assert.equal(pcm.sampleRate, 4000);
    assert.equal(pcm.channels[0]!.length, 100);
    assert.ok(Math.abs(pcm.channels[0]![50]! - 0.125) < 0.0001);
    const rejected = await shell.exec("sox in.wav out.wav tempo 0");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.ok(rejected.stderr.includes("must be between 0.1 and 100"));
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), output);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published SoX carries gain headroom through file and stdin chains", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const original = {
      sampleRate: 8000,
      channels: [Float64Array.of(0.75, -0.75, 0.75, -0.75), Float64Array.of(0.5, 0, 0, 0)]
    };
    const input = encodeWav(original);
    await writeFuseFile(fs, "/in.wav", input);
    for (const [name, effect] of [["ordinary", "gain -6"], ["headroom", "gain -h -6"]]) {
      const result = await shell.exec(`sox in.wav -b 32 -e signed-integer ${name}.wav ${effect}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    assert.deepEqual(await readFuseFile(fs, "/headroom.wav"), await readFuseFile(fs, "/ordinary.wav"));
    const attenuated = decodePcm(await readFuseFile(fs, "/ordinary.wav"));
    assert.ok(Math.abs(attenuated.channels[0]![0]! - 0.75 * 10 ** (-6 / 20)) <= 2 / 2 ** 31);

    for (const source of ["in.wav", "-t wav - < in.wav"]) {
      const result = await shell.exec(`sox ${source} -b 32 -e signed-integer out.wav gain -h -6 gain -r`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const restored = decodePcm(await readFuseFile(fs, "/out.wav"));
      assert.equal(restored.sampleRate, original.sampleRate);
      assert.equal(restored.channels.length, original.channels.length);
      for (const [index, expected] of original.channels.entries()) {
        const actual = restored.channels[index]!;
        assert.equal(actual.length, expected.length);
        for (const [frame, value] of expected.entries()) {
          assert.ok(Math.abs(actual[frame]! - value) <= 2 / 2 ** 31,
            `channel ${index}, frame ${frame}: ${actual[frame]} != ${value}`);
        }
      }
    }
    for (const [effect, message] of [
      ["gain -r", "can't reclaim headroom"],
      ["gain -h -6 gain -n -r", "only one of -n, -r may be given"]
    ]) {
      const result = await shell.exec(`sox in.wav rejected.wav ${effect}`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes(message!), result.stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
