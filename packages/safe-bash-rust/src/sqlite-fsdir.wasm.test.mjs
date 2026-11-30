import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/fsdir-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} fsdir matches native SQLite over virtual files`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    const setup = await shell.exec("mkdir -p /work/data/sub; printf 'row\\n' > /work/data/row.txt; printf '\\000\\377' > /work/data/sub/bin; ln -s sub /work/data/link; cd /work");
    assert.equal(setup.exitCode, 0, setup.stderr);
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.sql, cwd: "/work"});
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.sql + result.stderr);
      if (item.error) assert.ok(result.stderr.includes(item.error.slice(item.error.indexOf(": ") + 2)), result.stderr);
      else assert.equal(result.stderr, "");
    }
    await assert.rejects(shell.exec("sqlite3 :memory: \"SELECT name FROM fsdir('data');\"", {cwd: "/work", limits: {maxOutputBytes: 1}}), {name: "ShellLimitError", limit: "maxOutputBytes"});
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
