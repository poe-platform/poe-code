import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-zgrep/src/zero-pattern-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} grep skips unused regex validation with a zero match limit`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`${item.command} ${args}`, {stdin: Buffer.from(item.inputHex, "hex")});
      assert.equal(result.exitCode, item.exitCode, `${args}: ${result.stderr}`);
      assert.equal(result.stdout, item.stdout, args);
      assert.equal(Boolean(result.stderr), item.hasError, `${args}: ${result.stderr}`);
      if (item.error) assert.ok(result.stderr.toLowerCase().includes(item.error), result.stderr);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
