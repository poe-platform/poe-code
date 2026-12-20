import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Raw pixels and frame metadata agree in ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
for (const { background, pause } of [
  { background: "-background black", pause: "00000000" },
  { background: "", pause: "ffffff00" },
]) {
  test(`bundled OptimizePlus preserves pause RGB with ${background || "default background"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      const result = await shell.exec(`magick \\( -size 2x2 -delay 1x24 xc:red \\) \\( -size 2x2 -delay 7x1000 xc:red \\) \\( -size 2x2 -delay 1x3 xc:blue \\) ${background} -layers OptimizePlus -loop 4 -depth 8 -write rgba:/before.raw -write /out.gif -write rgba:/after.raw -format '%s:%wx%h%O:%T:%D;' info:/out.meta`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      for (const path of ["/before.raw", "/after.raw"]) {
        assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), "ff0000ff".repeat(4) + pause + "0000ffff".repeat(4));
      }
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.meta")), "0:2x2+0+0:1:None;1:1x1-1-1:7:None;2:2x2+0+0:1:None;");
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
