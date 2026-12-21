import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg keeps explicit G.726 audio in MOV", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    const input = Buffer.alloc(2050);
    for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i /in -c:a g726 -b:a 32000 -f mov /out.mov");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out.mov"));
    const entry = output.indexOf("stsd") + 16;
    assert.equal(output.subarray(entry, entry + 4).toString("hex"), "6d730045");
    const mdat = output.indexOf("mdat");
    const payload = output.subarray(mdat + 4, mdat - 4 + output.readUInt32BE(mdat - 4));
    assert.equal(payload.length, 513);
    assert.equal(createHash("sha256").update(payload).digest("hex"),
      "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
    const stts = output.indexOf("stts");
    assert.equal(output.readUInt32BE(stts + 8), 1);
    assert.equal(output.readUInt32BE(stts + 12), 1);
    assert.equal(output.readUInt32BE(stts + 16), 1025);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
