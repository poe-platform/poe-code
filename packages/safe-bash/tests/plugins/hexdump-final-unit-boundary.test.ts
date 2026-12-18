import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled hexdump stops at final units while independent formats still redirect", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(hexdumpCommands({ dialect: "util-linux", limits: { maxOutputBytes: 14 } }));
  t.after(() => shell.dispose());
  const formats = '-e \'"end=%_Ax\\n" 1/1 "%1000000000x"\' -e \'1/1 "<%02x>"\'';
  const result = await shell.exec(`hexdump ${formats} > /output`, { stdin: "AB" });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "<41><42>end=2\n");

  const alias = await shell.exec(`hd ${formats}`, { stdin: "A" });
  assert.deepEqual([alias.exitCode, alias.stdout, alias.stderr], [0, "<41>end=1\n", ""]);
});
