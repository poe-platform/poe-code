import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";

test("published alias lists non-BMP names in UTF-8 byte order", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());

  const defined = await session.exec("alias 'a\u{10000}=astral' 'a\uE000=bmp'");
  assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
  const listed = await session.exec("alias");
  assert.deepEqual([listed.stdout, listed.stderr, listed.exitCode], [
    "alias a\uE000='bmp'\nalias a\u{10000}='astral'\n", "", 0,
  ]);
});
