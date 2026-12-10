import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-col/src/line-whitespace-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} col line-count whitespace matches native`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      for (const args of [["-l", item.value], [`-l${item.value}`], [`--lines=${item.value}`]]) {
        const command = "col " + args.map(arg => `'${arg}'`).join(" ");
        const result = await shell.exec(command, {stdin: "x\n"});
        assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.name);
        if (item.exitCode === 0) assert.equal(result.stderr, "");
        else assert.ok(result.stderr.startsWith("col: bad -l argument"));
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
