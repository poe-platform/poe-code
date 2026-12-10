import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import {formatQueryParts, type QueryOutputOptions} from "./query-output.js";
import cases from "./aligned-width-cases.json" with {type: "json"};

// Expected output captured from the SQLite 3.51.0 shell.
for (const item of cases) test(`sqlite3 wraps ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});

const options: QueryOutputOptions = {mode: "column", insertTable: "t", showHeaders: false,
  colSeparator: "|", rowSeparator: "\n", nullValue: "", widths: [4096]};

test("wrapped text and BLOBs preserve Unicode across streaming fragments", () => {
  const value = "a".repeat(4095) + "😀é\r\nx";
  for (const cell of [value, new TextEncoder().encode(value)]) {
    const parts = [...formatQueryParts({columns: ["n"], rows: [[cell]]}, options)];
    assert.ok(parts.every(part => part.length <= 8192));
    assert.equal(parts.join(""), "a".repeat(4095) + "😀\né" + " ".repeat(4095) + "\nx" + " ".repeat(4095) + "\n");
  }
});

test("CRLF across text and BLOB fragment boundaries does not create an extra line", () => {
  const value = "a".repeat(4095) + "\r\nbc";
  for (const cell of [value, new TextEncoder().encode(value)]) {
    assert.equal([...formatQueryParts({columns: ["n"], rows: [[cell]]}, {...options, widths: [4095]})].join(""),
      "a".repeat(4095) + "\nbc" + " ".repeat(4093) + "\n");
  }
});

for (const mode of ["column", "table", "box", "markdown"]) {
  test(`wrapped ${mode} output respects the command byte budget`, async () => {
    let written = 0, stderr = "";
    const result = await createSqlite3Command({
      limits: {maxOutputBytes: 100},
      engine: {tables: new Map(), executeStatement() {
        return {columns: ["label"], rows: [["😀".repeat(10000)]]};
      }}
    }).execute({
      command: "sqlite3", ...createCommandArguments([":memory:", `.mode ${mode}`, ".width -2", "SELECT 1;"]),
      fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: {async *[Symbol.asyncIterator]() {}},
      stdout: {async write(bytes) {written += bytes.length;}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("maxOutputBytes"), stderr);
    assert.ok(written <= 100);
  });
}
