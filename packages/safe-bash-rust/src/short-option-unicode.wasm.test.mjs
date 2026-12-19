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
      for (const position of ["single", "first", "after-known"]) {
        for (const [command, args, exitCode, hint] of [
          ["basenc", `--base64 '-${position === "after-known" ? "di" : ""}${character}${position === "single" ? "" : "z"}'`, 1, "Try 'basenc --help' for more information.\n"],
          ["col", `'-${position === "after-known" ? "bx" : ""}${character}${position === "single" ? "" : "z"}'`, 1, "Try 'col --help' for more information.\n"],
          ["zgrep", `'-${position === "after-known" ? "in" : ""}${character}${position === "single" ? "" : "z"}' x`, 2, ""],
        ]) await t.test(`${command} ${args}`, async () => {
          const result = await shell.exec(`${command} ${args}`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr],
            [exitCode, "", `${command}: invalid option -- '${character}'\n${hint}`]);
        });
      }
      await t.test(`zgrep preserves ${character} in attached pattern arguments`, async () => {
        const result = await shell.exec(`zgrep '-nFe${character}'`, {stdin: `${character}\nother\n`});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `1:${character}\n`, ""]);
      });
    }
    await t.test("basenc rejects an unknown short option before reading input", async () => {
      const result = await shell.exec("basenc --base64 -? /missing", {
        stdin: { [Symbol.asyncIterator]() { return { next() { assert.fail("invalid option consumed stdin"); } }; } },
      });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [1, "", "basenc: invalid option -- '?'\nTry 'basenc --help' for more information.\n"]);
    });
    await t.test("col rejects an unknown short option before reading input", async () => {
      const result = await shell.exec("col '-?z'", {
        stdin: { [Symbol.asyncIterator]() { return { next() { assert.fail("invalid option consumed stdin"); } }; } },
      });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [1, "", "col: invalid option -- '?'\nTry 'col --help' for more information.\n"]);
    });
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
