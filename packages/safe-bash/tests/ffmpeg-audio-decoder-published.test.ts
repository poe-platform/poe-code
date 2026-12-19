import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 (@ffmpeg/core 0.12.10): automatic PCM16 yields 1025 samples;
// forcing pcm_u8 decodes each of the 2050 input bytes as (byte - 128) * 256.
const input = Buffer.alloc(2050);
for (let i = 0; i < 1025; i++) input.writeInt16LE(Math.round(6000 * Math.sin(i * 0.13)), i * 2);
const unsigned = Buffer.alloc(input.length * 2);
for (let i = 0; i < input.length; i++) unsigned.writeInt16LE((input[i]! - 128) * 256, i * 2);

for (const option of ["-c:a", "-acodec", "-codec:a"]) {
  test(`bundled FFmpeg applies input audio decoder ${option} independently of output encoding`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const prefix = "ffmpeg -v error -y -f s16le -ar 8000 -ac 1";
      const output = "-i /in -c:a pcm_s16le -f s16le /out";
      const automatic = await shell.exec(`${prefix} ${output}`);
      assert.equal(automatic.exitCode, 0, automatic.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);

      const selected = await shell.exec(`${prefix} ${option} pcm_u8 ${output}`);
      assert.equal(selected.exitCode, 0, selected.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), unsigned);

      // Substitution follows the same command implementation; it must preserve status and bytes.
      const substitution = await shell.exec(`result=$(${prefix} ${option} pcm_u8 ${output})`);
      assert.equal(substitution.exitCode, 0, substitution.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), unsigned);

      for (const decoder of ["aac", "does_not_exist"]) {
        const command = `${prefix} ${option} ${decoder} ${output}`;
        const rejected = await shell.exec(command);
        assert.notEqual(rejected.exitCode, 0, rejected.stderr);
        assert.ok(rejected.stderr.length > 0);
        const captured = await shell.exec(`result=$(${command})`);
        assert.notEqual(captured.exitCode, 0, captured.stderr);
      }

      // A decoder option applies only to the next input. Select the second input alone.
      const reset = await shell.exec(`${prefix} ${option} pcm_u8 -i /in -f s16le -ar 8000 -ac 1 -i /in -map 1:a -c:a pcm_s16le -f s16le /out`);
      assert.equal(reset.exitCode, 0, reset.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
