import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/quoted-regex-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native quoted regex literals`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.name);
      if ("stderr" in item) assert.equal(result.stderr, item.stderr, item.name);
      else if (item.exitCode) assert.match(result.stderr, /^Error: /u, item.name);
      else assert.equal(result.stderr, "", item.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq quoted regex retains search and output budgets", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [expression, limits, diagnostic] of [
      ['match("\\\\Q.a\\\\E";"g")', {maxLoopIterations: 100}, /maxSteps/u],
      ['[match("\\\\Q.a\\\\E";"g")]', {maxMemoryBytes: 4096}, /maxMemoryBytes/u],
    ]) {
      const result = await shell.exec(`yq '${expression}'`, {stdin: ".a".repeat(20), limits});
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, diagnostic);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
