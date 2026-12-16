import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file preserves metadata and aligned output through shell execution", async t => {
  const fs = await fixture({ a: "hello\r\n", longer: "hello\n", "bad\nname": "hello\n" });
  const shell = new Shell({ fs, cwd: "/work" }).use(fileCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("file a longer 'bad\nname'");
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a:           ASCII text, with CRLF line terminators\nlonger:      ASCII text\nbad\\012name: ASCII text\n");
  const mime = await shell.exec("file -bi a");
  assert.equal(mime.exitCode, 0); assert.equal(mime.stderr, "");
  assert.equal(mime.stdout, "text/plain; charset=us-ascii\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/a")), "hello\r\n");
});
