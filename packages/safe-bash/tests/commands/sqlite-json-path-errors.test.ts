import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";

for (const stdin of [false, true]) test(`sqlite3 JSON path diagnostics through Shell: ${stdin ? "stdin" : "argv"}`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const sql = "SELECT json_extract('{}','bad');";
    const result = await shell.exec(stdin
      ? `sqlite3 :memory: <<'SQL'\n${sql}\nSQL`
      : `sqlite3 :memory: "${sql}"`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `${stdin ? "Runtime error near line 1:" : "Error: stepping,"} bad JSON path: 'bad'\n`);
    const status = await shell.exec(`sqlite3 :memory: "${sql}"; echo "rc=$?"`);
    assert.equal(status.stdout, "rc=1\n");
  } finally {
    await shell.dispose();
  }
});
