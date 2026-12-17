import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { svgoCommands } from "../../src/commands/svgo/index.js";

test("published svgo optimizes SVG through shell redirection and in-place files", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(svgoCommands());
  t.after(() => shell.dispose());
  const source = '<svg><rect id="unused" x="0" y="0" width="10" height="20" fill="#ff0000"/></svg>';
  const expected = '<svg><path fill="red" d="M0 0h10v20H0z"/></svg>';
  await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
  const redirected = await shell.exec("svgo input.svg -o - > /output.svg");
  assert.equal(redirected.exitCode, 0, redirected.stderr);
  assert.equal(redirected.stdout, "");
  assert.equal(redirected.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.svg")), expected);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.svg")), source);
  const inPlace = await shell.exec("svgo input.svg --multipass --quiet");
  assert.equal(inPlace.exitCode, 0, inPlace.stderr);
  assert.equal(inPlace.stdout, "");
  assert.equal(inPlace.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.svg")), expected);
});
