import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-sqlite3/src/display-changes-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) for (const item of cases) test(`${runtime} sqlite3 display changes: ${item.name}`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
    const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    for (const [path, content] of Object.entries(item.files ?? {})) {
      assert.equal((await shell.exec(`cat ${path}`)).stdout, content);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
