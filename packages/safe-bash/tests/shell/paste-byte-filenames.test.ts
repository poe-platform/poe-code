import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { pasteCommands } from "../../src/commands/paste/index.js";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("paste preserves byte-valued filename variables through the installed command", async t => {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/raw", new TextEncoder().encode("a\nb\n"));
 await writeFuseFile(fs, "/�", new TextEncoder().encode("x\ny\n"));
 const lookup = fs.lookup;
 t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) =>
  lookup(parent, name.length === 1 && name[0] === 255 ? new TextEncoder().encode("raw") : name, options));
 const shell = new Shell({ fs }).use(pasteCommands());
 t.after(() => shell.dispose());
 const result = await shell.exec("name=$'\\xff'; paste \"$name\" �");
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(result.stdout, "a\tx\nb\ty\n");
 assert.equal(result.stderr, "");
 t.mock.method(fs, "read", async () => { throw new FsError("EIO"); });
 const failed = await shell.exec("name=$'\\xff'; paste \"$name\" �");
 assert.equal(failed.exitCode, 1);
 assert.equal(failed.stdout, "");
 assert.equal(failed.stderr, "paste: ''$'\\377': Input/output error\npaste: ''$'\\357\\277\\275': Input/output error\n");
});
