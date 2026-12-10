import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSqlite3Command, evalSyncSqlite3 } from "./index.js";
import fixture from "./dump-temporary-case.json" with { type: "json" };

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({ wasmBinary } as Parameters<typeof init>[0]);

for (const mode of ["async", "sync"]) {
  async function dump(input: string) {
    if (mode === "sync") {
      const output = evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]);
      assert.equal(typeof output, "string");
      return output!;
    }
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]),
      fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual([result.exitCode, stderr], [0, ""]);
    return stdout;
  }

  test(`dump omits connection parameter bindings (${mode})`, async () => {
    assert.equal(await dump(".parameter set @hidden 42\n.dump\n"), "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCOMMIT;\n");
  });

  for (const option of ["", "--data-only", "--preserve-rowids", "--nosys", "--data-only --preserve-rowids --nosys"]) {
    for (const pattern of ["", "hidden%", "sqlite_parameters"]) {
      test(`dump excludes temporary objects (${mode}, ${option}, ${pattern})`, async () => {
        const setup = fixture.setup.replace("CREATE TABLE kept(id INTEGER PRIMARY KEY,", "CREATE TABLE kept(id INTEGER PRIMARY KEY AUTOINCREMENT,");
        const output = await dump(setup + `.dump ${option} ${pattern}\n`);
        assert.ok(!output.toLowerCase().includes("hidden"), output);
        assert.ok(!output.includes("private"), output);
        assert.ok(!output.includes("sqlite_parameters"), output);
        const restored = new sqlite.oo1.DB();
        try {
          if (option.includes("--data-only")) restored.exec("CREATE TABLE kept(id INTEGER PRIMARY KEY AUTOINCREMENT,value TEXT);");
          if (output.trim()) restored.exec(output);
          if (!pattern) {
            assert.deepEqual(restored.selectArrays("SELECT rowid,id,value FROM kept"), [[7,7,"saved"]]);
            if (!option.includes("--data-only")) assert.deepEqual(restored.selectArrays("SELECT name FROM sqlite_schema WHERE type IN ('index','trigger') ORDER BY name"), [["kept_idx"],["kept_tr"]]);
            assert.deepEqual(restored.selectArrays("SELECT name,seq FROM sqlite_sequence"), [["kept",7]]);
          } else {
            assert.ok(!output.includes("kept"), output);
          }
          assert.deepEqual(restored.selectArrays("PRAGMA integrity_check"), [["ok"]]);
        } finally { restored.close(); }
      });
    }
  }
}
