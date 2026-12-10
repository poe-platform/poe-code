import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

test("public yq shorthand Unicode diagnostics match Rust", async () => {
  const ts = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  const rust = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const mode of ["", "eval", "eval-all"]) {
      for (const prefix of ["-", "-n", "-ne"]) {
        const baselines = await Promise.all([ts, rust].map(shell => shell.exec(`yq ${mode} ${prefix}qx`)));
        for (const character of ["😀", "𐐀", "é"]) {
          const argument = `${prefix}${character}x`;
          const command = `yq ${mode} ${argument}`;
          for (const [index, shell] of [ts, rust].entries()) {
            const usage = baselines[index].stderr.slice(baselines[index].stderr.indexOf("\n") + 1);
            const expected = [1, "", `Error: unknown shorthand flag: '${character}' in ${argument}\n${usage}`];
            const result = await shell.exec(command);
            assert.deepEqual([result.exitCode, result.stdout, result.stderr], expected, command);
          }
        }
      }
    }
    for (const [command, output] of [
      ["yq -nNe 'true'", "true\n"],
      ["yq -nI0 -ojson '[1,2]'", "[1,2]\n"],
      ["yq -n --expression='\"😀\"' ", "😀\n"],
      ["yq -n --expression='\"𐐀\"' ", "𐐀\n"],
    ]) {
      for (const shell of [ts, rust]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, output, ""], command);
      }
    }
    for (const shell of [ts, rust]) {
      const result = await shell.exec("yq --😀");
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.startsWith("Error: unknown flag: --😀\nUsage:"));
    }
    assert.equal(rust._companion, null);
  } finally {await ts.dispose(); await rust.dispose();}
});
