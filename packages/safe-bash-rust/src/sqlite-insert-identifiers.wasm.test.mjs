import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../tests/fixtures/sqlite-insert-identifiers.json" with {type: "json"};

test(`Rust sqlite3 decodes INSERT identifiers and reopens binary databases`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const fs = shell.fs;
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
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
