import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./create-as-cases.json" with {type: "json"};

// Output captured from SQLite 3.43.2.
for (const item of cases) test(`sqlite3 preserves CREATE-AS schema: ${item.input}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  const files = new Map<string, Uint8Array>();
  const [before, after] = item.input.split(".open /ctas.db\n");
  const execute = (input: string, args: string[]) => evalSyncSqlite3(new TextEncoder().encode(input), args,
    path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; });
  const first = execute(before!, item.args);
  assert.equal(after === undefined ? first : first! + execute(after, ["/ctas.db"]), item.stdout);
});
