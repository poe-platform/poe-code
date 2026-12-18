import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { iconvCommands } from "../../src/commands/iconv/index.js";

test("published iconv converts Chinese, Cyrillic and stateful Japanese encodings through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(iconvCommands());
  t.after(() => shell.dispose());
  for (const [encoding, input, text] of [
    ["GB18030", "d6d0cec49439fc36", "中文😀"],
    ["KOI8-R", "f0d2c9d7c5d4", "Привет"],
    ["UTF-7", "2b5a65566e4c4971652d", "日本語"],
    ["ISO-2022-JP", "1b2442467c4b5c386c1b2842", "日本語"],
  ] as const) {
    const decoded = await shell.exec(`iconv -f ${encoding} -t UTF-8`, { stdin: Buffer.from(input, "hex") });
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    assert.equal(decoded.stdout, text);
    const encoded = await shell.exec(`iconv -f UTF-8 -t ${encoding} -o /encoded`, { stdin: text });
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.equal(encoded.stdout, "");
    assert.equal(encoded.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/encoded")).toString("hex"), input);
  }
});
