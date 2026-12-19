import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

test("published SoX concatenates a virtual M3U and bounds recursive playlists by the open-file limit", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    for (const [name, sample] of [["a", 0.25], ["b", 0.5]] as const) {
      await writeFuseFile(fs, `/${name}.wav`, encodeWav({
        sampleRate: 8, channels: [Float64Array.of(sample)]
      }, { bitsPerSample: 16 }));
    }
    await writeFuseFile(fs, "/list.m3u", new TextEncoder().encode("# tracks\na.wav\nb.wav\n"));
    const result = await shell.exec("sox list.m3u out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), { sampleRate: 8, channels: [Float64Array.of(0.25, 0.5)] });
    assert.equal(parseAudio(output).streams[0]!.bitsPerSample, 16);
    await writeFuseFile(fs, "/list.m3u", new TextEncoder().encode("./list.m3u\n"));
    const rejected = await shell.exec("sox list.m3u out.wav");
    assert.equal(rejected.exitCode, 1);
    assert.ok(rejected.stderr.includes("No file descriptors available"));
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), output);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
