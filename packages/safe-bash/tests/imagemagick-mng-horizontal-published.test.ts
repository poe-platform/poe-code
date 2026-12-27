import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/mng-horizontal.json" with { type: "json" };

for (const fixture of fixtures.filter(({ name }) => ["repeat-2x1-f2", "4x3-mx1-my1"].includes(name))) {
  test(`bundled MNG horizontal magnification: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const input = Buffer.from(fixture.source, "base64");
    try {
      await writeFuseFile(fs, "/in.mng", input);
      for (const command of [
        "magick /in.mng -depth 8 rgba:/out.rgba",
        "magick /in.mng -coalesce -depth 8 rgba:/out.rgba",
        "magick mng:- -depth 8 rgba:/out.rgba < /in.mng",
      ]) {
        await writeFuseFile(fs, "/out.rgba", Buffer.from("sentinel"));
        const result = await shell.exec(command, { signal: AbortSignal.timeout(10000) });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.rgba")).toString("hex"), fixture.expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mng")), input);
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
