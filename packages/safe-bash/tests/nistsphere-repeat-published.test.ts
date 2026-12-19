import assert from "node:assert/strict";
import { it } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

it("bundled FFprobe appends repeated NIST fields with case-insensitive keys", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
  try {
    const header = "NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\nspeaker -s3 Kay\nSPEAKER -s3 Bob\nend_head\n";
    await writeFuseFile(fs, "/in.sph", Buffer.concat([Buffer.from(header.padEnd(1024, " ")), Buffer.alloc(200)]));
    for (const format of ["", "-f nistsphere"]) {
      const result = await shell.exec(`ffprobe -v error ${format} -show_entries format_tags -of json /in.sph`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), { format: { tags: { SPEAKER: "KayBob" } } });
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
