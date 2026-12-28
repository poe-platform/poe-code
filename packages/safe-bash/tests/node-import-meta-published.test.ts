import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { nodeCommands } from "../src/commands/node/index.js";

test("bundled node reads assets relative to each ES module's file URL", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(nodeCommands());
  try {
    await mkdirFusePath(fs, "/lib");
    for (const [path, source] of Object.entries({
      "/main.mjs": "import {read} from './lib/café helper.mjs'; console.log(import.meta.url); console.log(read());",
      "/lib/café helper.mjs": "import fs from 'node:fs'; export function read() { return fs.readFileSync(new URL('./data.txt', import.meta.url), 'utf8'); }",
      "/data.txt": "WRONG DIRECTORY",
      "/lib/data.txt": "REPORT DATA",
    })) await writeFuseFile(fs, path, new TextEncoder().encode(source));
    const result = await shell.exec("node /main.mjs");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "file:///main.mjs\nREPORT DATA\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
