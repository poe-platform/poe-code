import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../tests/fixtures/sqlite-dump-options.json", import.meta.url), "utf8"));

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary});

for (const runtime of ["TypeScript", "Rust"]) {
  for (const c of cases) test(`${runtime} public SQLite dump: ${c.name}`, async () => {
    let shell, fs;
    if (runtime === "Rust") {
      shell = new RustWasmBash({cwd: "/", forceNative: true});
      fs = shell.fs;
    } else {
      const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
      fs = createMemoryFuseFileSystem();
      shell = new Shell({fs: fs}).use(agentCommands());
    }
    const restored = new sqlite.oo1.DB();
    try {
      let source = c.source, database = ":memory:";
      if (c.imported) {
        const original = new sqlite.oo1.DB();
        try {
          original.exec(source);
          await writeFuseFile(fs, "/source.db", sqlite.capi.sqlite3_js_db_export(original));
        } finally {original.close();}
        source = "";
        database = "/source.db";
      }
      const dump = await shell.exec(`sqlite3 ${database}`, {stdin: source + (c.command ?? `.dump ${c.args}`) + "\n"});
      if (runtime === "Rust") assert.equal(shell._companion, null);
      if (c.error) {
        assert.equal(dump.exitCode, 1);
        assert.equal(dump.stdout, "");
        assert.ok(dump.stderr.includes(c.error), dump.stderr);
        return;
      }
      assert.deepEqual([dump.exitCode, dump.stderr], [0, ""]);
      if (c.args.includes("data-only")) {
        for (const sql of ["PRAGMA", "BEGIN", "CREATE", "COMMIT"]) assert.ok(!dump.stdout.includes(sql), dump.stdout);
      } else assert.ok(dump.stdout.startsWith("PRAGMA foreign_keys=OFF;\n"), dump.stdout);
      for (const absent of c.absent ?? []) assert.ok(!dump.stdout.toLowerCase().includes(absent), dump.stdout);
      if (c.literal) assert.equal(dump.stdout.includes(c.literal.replaceAll("'", "''")), c.args.includes("newlines"), dump.stdout);
      if (c.restore) restored.exec(c.restore);
      if (dump.stdout.trim()) restored.exec(dump.stdout);
      for (const check of c.checks) assert.deepEqual(restored.selectArrays(check.sql), check.rows, `${check.sql}\n${dump.stdout}`);
      assert.deepEqual(restored.selectArrays("PRAGMA integrity_check"), [["ok"]]);
    } finally {restored.close(); await shell.dispose();}
  });
}
