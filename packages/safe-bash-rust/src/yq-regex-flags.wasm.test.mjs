import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";

const {cases} = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/regex-flag-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq regex flags match native exit status and diagnostics`, async () => {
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
  } finally {await shell.dispose();}
});

test("Rust jq preserves explicit case insensitive regex flags", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    // jq-1.7 accepts i for both functions, independently of Mike yq's flags.
    for (const expression of ['match("a";"i") | .string', 'capture("(?<x>a)";"i") | .x']) {
      const result = await shell.exec(`jq -r '${expression}'`, {stdin: '"A"\n'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "A\n", ""]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
