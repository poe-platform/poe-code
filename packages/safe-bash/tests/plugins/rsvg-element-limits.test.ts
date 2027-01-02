import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert bounds single elements and preserves output on rejection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands({ limits: { maxElementBytes: 65_536 } }));
  const encoder = new TextEncoder();
  const document = (body: string) => encoder.encode(`<svg width="8" height="8">${body}</svg>`);
  try {
    const output = encoder.encode("keep this file");
    await writeFuseFile(fs, "/output.pdf", output);
    for (const body of [
      `<path d="M0 0 L${"0".repeat(65_537)} 1"/>`,
      `<text>${"x".repeat(65_537)}</text>`
    ]) {
      const input = document(body);
      await writeFuseFile(fs, "/input.svg", input);
      const result = await shell.exec("rsvg-convert -f pdf -o /output.pdf /input.svg");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "rsvg-convert: SVG element byte limit exceeded\n");
      assert.deepEqual(await readFuseFile(fs, "/output.pdf"), output);
      assert.deepEqual(await readFuseFile(fs, "/input.svg"), input);
    }
    await writeFuseFile(fs, "/input.svg", document('<path d="M0 0 L0 1"/><text>x</text>'));
    const result = await shell.exec("rsvg-convert -f pdf -o /output.pdf /input.svg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, "/output.pdf")).subarray(0, 5)), "%PDF-");
  } finally { await shell.dispose(); await fs.destroy(); }
});
