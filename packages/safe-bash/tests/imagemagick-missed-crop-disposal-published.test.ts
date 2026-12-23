import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled convert resets only Background disposal when a crop misses", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });

  for (const disposal of ["Background", "Previous", "None"]) {
    for (const missed of [true, false]) {
      const result = await shell.exec(`convert -size 2x2 xc:red -set dispose ${disposal} -crop ${missed ? "1x1+8+8" : "1x1+0+0"} -format '%D;' info:/out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr.includes("geometry does not contain image"), missed);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")),
        `${missed && disposal === "Background" ? "None" : disposal};`);
    }
  }
});

// Recorded ImageMagick 7.1.2-35 Q16-HDRI results. The four-frame GIFs have
// positioned transparent patches and Previous/Background disposal. Repaging
// a missed Background crop must not clear the yellow pixel in the last frame.
for (const { delays, gif } of [
  {
    delays: [7, 13, 0, 255],
    gif: "R0lGODlhBAADAPIAAP8AAAAA/wD/AP//AAD///8A/1hjb01YYyH/C05FVFNDQVBFMi4wAwECAAAh+QQEBwAHACwAAAAABAADAAADDQgoOEhYaAgoOEhYaAkAIfkEDQ0ABwAsAQAAAAIAAgAAAwUYeCgYCQAh+QQJAAAHACwAAAIAAgABAAADA3hYCQAh+QQE/wAHACwDAAAAAQABAAADAigJADs=",
  },
  {
    delays: [0, 1, 100, 65535],
    gif: "R0lGODlhBAADAPIAAP8AAAAA/wD/AP//AAD///8A/1hjb01YYyH/C05FVFNDQVBFMi4wAwECAAAh+QQEAAAHACwAAAAABAADAAADDQgoOEhYaAgoOEhYaAkAIfkEDQEABwAsAQAAAAIAAgAAAwUYeCgYCQAh+QQJZAAHACwAAAIAAgABAAADA3hYCQAh+QQE//8HACwDAAAAAQABAAADAigJADs=",
  },
]) {
  test(`bundled crop/repage/coalesce preserves pixels and delays ${delays.join("/")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in.gif", Buffer.from(gif, "base64"));

    const result = await shell.exec("convert /in.gif -filter point -resize '3x2!' -crop 2x1+1+0 +repage -coalesce -format '%wx%h %g %T %D;' -write info:/frames -write /out.gif -depth 8 rgba:/out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("geometry does not contain image"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/frames")),
      delays.map(delay => `2x1 2x1+0+0 ${delay} None;`).join(""));
    const expected = Buffer.from("ffff00ff00ffffff0000ffff00ffffffffff00ff00ffffffffff00ff00ffffff", "hex");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);

    const decoded = await shell.exec("convert /out.gif -format '%wx%h %g %T %D;' -write info:/frames -depth 8 rgba:/decoded.raw");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/decoded.raw")), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/frames")),
      delays.map(delay => `2x1 2x1+0+0 ${delay} None;`).join(""));
  });
}
