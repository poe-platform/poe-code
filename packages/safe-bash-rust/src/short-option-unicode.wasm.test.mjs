import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} short-option Unicode diagnostics`, async t => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const character of ["?", "é", "😀", "𐐀"]) {
      for (const clustered of [false, true]) {
        for (const [command, args, exitCode] of [
          ["basenc", `--base64 '-${clustered ? "di" : ""}${character}z'`, 1],
          ["col", `'-${clustered ? "bx" : ""}${character}z'`, 1],
          ["zgrep", `'-${clustered ? "in" : ""}${character}z' x`, 2],
        ]) await t.test(`${command} ${args}`, async () => {
          const result = await shell.exec(`${command} ${args}`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr],
            [exitCode, "", `${command}: invalid option -- '${character}'\n`]);
        });
      }
      await t.test(`zgrep preserves ${character} in attached pattern arguments`, async () => {
        const result = await shell.exec(`zgrep '-nFe${character}'`, {stdin: `${character}\nother\n`});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `1:${character}\n`, ""]);
      });
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
