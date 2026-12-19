import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

test("bundled ffmpeg preserves output when simple audio filtering is disabled", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands({ features: { filterGraph: false } }));
  try {
    await writeFuseFile(fs, "/in.raw", Buffer.from("d00730f8a00f60f0", "hex"));
    await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
    const result = await shell.exec("ffmpeg -y -v error -f s16le -ar 8000 -ac 1 -i /in.raw -af volume=0.5 -f s16le /out.raw");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "ffmpeg: Filtergraph processing is disabled by consumer feature configuration\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString(), "KEEP");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
