import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-sqlite3/src/change-counters-cases.json", import.meta.url), "utf8"));

const returningCases = JSON.parse(await readFile(new URL("../tests/fixtures/sqlite-returning.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) for (const item of [...cases, ...returningCases]) test(`${runtime} sqlite3 change counters: ${item.name}`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
