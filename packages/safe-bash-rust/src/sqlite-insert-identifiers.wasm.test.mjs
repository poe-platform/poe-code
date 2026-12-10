import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../tests/fixtures/sqlite-insert-identifiers.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 decodes INSERT identifiers and reopens binary databases`, async () => {
  let shell, fs;
  if (runtime === "Rust") {
    shell = new RustWasmBash({cwd: "/", forceNative: true});
    fs = shell.fs;
  }
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    fs = createMemoryFuseFileSystem();
    shell = new Shell({fs: fs}).use(agentCommands());
  }
  try {
    for (const [index, c] of cases.entries()) {
      const path = `/insert-${index}.db`;
      for (const [stdin, stdout] of [[c.setup, ""], [c.reopen, c.stdout]]) {
        const result = await shell.exec(`sqlite3 ${path}`, {stdin});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], c.name);
        const bytes = await readFuseFile(fs, path);
        assert.equal(new TextDecoder().decode(bytes.subarray(0, 16)), "SQLite format 3\0");
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
