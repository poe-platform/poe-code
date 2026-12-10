import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSqlite3Command, evalSyncSqlite3 } from "./index.js";
const fixture: { cases: { name: string; input: string; stdout: string }[] } = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/sqlite-format-scientific.json", import.meta.url), "utf8"));

// Expected output and TEXT types captured from native SQLite 3.51.2.
for (const item of fixture.cases)
  test(`async sqlite scientific format: ${JSON.stringify(item.input)}`, async () => {
    let stdout = "",
      stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3",
      ...createCommandArguments([":memory:"]),
      cwd: "/",
      env: {},
      fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(item.input),
      signal: new AbortController().signal,
      stdout: {
        async write(bytes) {
          stdout += new TextDecoder().decode(bytes);
        }
      },
      stderr: {
        async write(bytes) {
          stderr += new TextDecoder().decode(bytes);
        }
      }
    });
    assert.deepEqual(
      { exitCode: result.exitCode, stdout, stderr },
      { exitCode: 0, stdout: item.stdout, stderr: "" }
    );
  });

for (const item of fixture.cases)
  test(`sync sqlite scientific format: ${item.name}`, () => {
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
  });
