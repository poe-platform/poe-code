import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";
import cases from "./json5-cases.json" with {type: "json"};

const sqlite = await init({wasmBinary: await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"))} as Parameters<typeof init>[0]);

for (const c of cases) {
  // Upstream multi-statement cases carry SQLite 3.53.4 CLI output, including real-number formatting.
  if (!c.name.startsWith("upstream ")) test(`SQLite reference JSON5: ${c.name}`, () => {
    const db = new sqlite.oo1.DB();
    try {
      if (c.setup) db.exec(c.setup);
      if (c.exitCode) assert.throws(() => db.selectArrays(c.query), /malformed JSON|FLAGS parameter/);
      else assert.equal(db.selectArrays(c.query).map(row => row.join("|") + "\n").join(""), c.stdout);
    } finally { db.close(); }
  });

  test(`sqlite3 JSON5: ${c.name}`, async () => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:", c.setup + c.query]),
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [c.exitCode, c.stdout, c.stderr]);
  });
}
