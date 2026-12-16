import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";

test("published hexdump colors redirected output and accepts informational options", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(hexdumpCommands({ dialect: "util-linux" }));
  try {
    const result = await shell.exec('hexdump --color=always -e \'2/1 "%02x_L[green:0x41,red] " "\\n"\' > output', { stdin: "AB" });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "\x1b[32m41\x1b[0m \x1b[31m42\x1b[0m\n");
    const plain = await shell.exec('hexdump -L -e \'1/1 "%02x_L[red]\\n"\'', { stdin: "A" });
    assert.deepEqual([plain.exitCode, plain.stdout, plain.stderr], [0, "41\n", ""]);
    const help = await shell.exec("hexdump --help /missing");
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.includes("--color"));
    const version = await shell.exec("hd -V /missing");
    assert.deepEqual([version.exitCode, version.stdout, version.stderr], [0, "hd (safe-bash virtual implementation)\n", ""]);
  } finally { await shell.dispose(); }
});
