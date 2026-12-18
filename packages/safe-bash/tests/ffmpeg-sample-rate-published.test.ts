import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg validates whole sample-rate values and accepts exponents", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.from("01000200030004000500060007000800", "hex");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    await writeFuseFile(fs, "/out.wav", input);
    const invalid = await shell.exec("ffmpeg -y -f s16le -ar 8000 -ac 1 -i /in.raw -ar:a:0 8000junk /out.wav");
    assert.equal(invalid.exitCode, 1, invalid.stderr);
    assert.ok(invalid.stderr.includes("Invalid sample rate"), invalid.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.wav")), input);
    const valid = await shell.exec("ffmpeg -y -f s16le -ar 8e3 -ac 1 -i /in.raw -ar:a:0 8e3 /out.wav");
    assert.equal(valid.exitCode, 0, valid.stderr);
    const probe = await shell.exec("ffprobe -v error -show_entries stream=sample_rate -of csv=p=0 /out.wav");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.equal(probe.stdout.trim(), "8000");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
