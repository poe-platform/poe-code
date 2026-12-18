import assert from "node:assert/strict";
import test from "node:test";
import { decodeImage } from "@poe-code/image-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("published magick and convert preserve namespace-prefixed SVG paint", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const source = new TextEncoder().encode('<s:svg xmlns:s="http://www.w3.org/2000/svg" width="40" height="30"><s:defs><s:linearGradient id="paint"><s:stop offset="0" stop-color="red"/><s:stop offset="1" stop-color="blue"/></s:linearGradient></s:defs><s:rect width="40" height="30" fill="url(#paint)"/></s:svg>');
  await writeFuseFile(fs, "/input.svg", source);
  await writeFuseFile(fs, "/alpha.svg", new TextEncoder().encode(new TextDecoder().decode(source)
    .replace('stop-color="blue"', 'stop-color="red"').replace('fill="url(#paint)"', 'fill="url(#paint)" opacity="0.5"')));
  for (const command of ["magick", "convert"]) {
    const result = await shell.exec(`${command} /input.svg /output.png`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const image = decodeImage(await readFuseFile(fs, "/output.png"));
    assert.deepEqual([image.width, image.height], [40, 30]);
    assert.deepEqual([...image.data.slice(0, 4)], [252, 0, 3, 255]);
    assert.deepEqual([...image.data.slice(156, 160)], [3, 0, 252, 255]);
    assert.deepEqual(await readFuseFile(fs, "/input.svg"), source);
    const translucent = await shell.exec(`${command} /alpha.svg /alpha.png`);
    assert.equal(translucent.exitCode, 0, translucent.stderr);
    assert.deepEqual([...decodeImage(await readFuseFile(fs, "/alpha.png")).data.slice(0, 4)], [255, 0, 0, 128]);
  }
});
