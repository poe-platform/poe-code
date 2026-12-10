import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";

const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/pick-duplicate-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq picks the first duplicate map key`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("Rust yq pick bounds repeated comparisons and copied values", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const input = `{${Array.from({length: 40}, (_, index) => `key${index}: ${index}`).join(", ")}}`;
    const search = await shell.exec(`yq 'pick([${Array(40).fill('"missing"').join(",")}])'`, {
      stdin: input, limits: {maxLoopIterations: 2000},
    });
    assert.notEqual(search.exitCode, 0);
    assert.match(search.stderr, /maxSteps/u);
    const repeated = await shell.exec(`yq 'pick([${Array(20).fill('"a"').join(",")}])'`, {
      stdin: `a: ${"x".repeat(512)}`, limits: {maxMemoryBytes: 8192},
    });
    assert.notEqual(repeated.exitCode, 0);
    assert.match(repeated.stderr, /maxMemoryBytes/u);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
