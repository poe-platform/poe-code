import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import zeroCountCases from "../../safe-bash-command-zgrep/src/zero-count-cases.json" with {type: "json"};
import invertedEmptyCases from "../../safe-bash-command-zgrep/src/inverted-empty-cases.json" with {type: "json"};

const cases = [...zeroCountCases, ...invertedEmptyCases];

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} grep and zgrep preserve zero-count and inverted-empty behavior`, async () => {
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
      if (runtime === "Rust") {
        const sync = shell.execSync(`${item.command} ${args}`, Buffer.from(item.inputHex, "hex"));
        assert.deepEqual([sync.exitCode, sync.stdout, sync.stderr], [result.exitCode, result.stdout, result.stderr], args);
      }
      assert.equal(result.exitCode, item.exitCode, `${args}: ${result.stderr}`);
      assert.equal(result.stdout, item.stdout, args);
      if (item.args.at(-1) === "/") assert.notEqual(result.stderr, "");
      else if (item.error) assert.ok(result.stderr.toLowerCase().includes(item.error), result.stderr);
      else assert.equal(result.stderr, "");
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
