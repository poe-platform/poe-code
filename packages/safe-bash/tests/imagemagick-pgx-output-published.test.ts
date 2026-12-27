import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const output of ["pgx:out.pgx", "pgx:- > out.pgx"]) {
  test(`bundled ImageMagick writes contiguous PGX rows through ${output}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const pixels = Buffer.from([0, 154, 255]);
    try {
      await writeFuseFile(fs, "/in.gray", pixels);
      const result = await shell.exec(`magick -size 1x3 -depth 8 gray:in.gray ${output}`,
        { signal: AbortSignal.timeout(8000) });
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      assert.equal(result.stdout, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.pgx")),
        Buffer.concat([Buffer.from("PG ML + 8 1 3\n"), pixels]));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.gray")), pixels);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
