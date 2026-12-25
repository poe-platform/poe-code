import assert from "node:assert/strict";
import test from "node:test";
import { textCommands } from "../../src/commands/text.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture } from "../commands/helpers.js";

test("aggregate Shell preserves cut delimiter bytes in pipelines, variables and redirections", async t => {
  const fs = await fixture({ ff: Buffer.from("61ff62ff630a", "hex"), fe: Buffer.from("61fe62fe630a", "hex"), bytes: "abcde\n", fields: "a:b:c\n" });
  const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C" }, commands: new CommandRegistry(textCommands()) });
  t.after(() => shell.dispose());
  for (const [script, expected] of [
    ["cut -b1- ff | cut -sd $'\\xff' -f2", "620a"],
    ["d=$'\\xfe'; cut --del=\"$d\" -f1,3 fe > selected; cut -b1- selected", "61fe630a"],
    ["cut -b1,3 --output-delimiter=$'\\xff' < bytes", "61ff630a"],
    ["cut -d: -f1,3 --out $'\\xfe\\xff' fields", "61feff630a"],
    ["cut -d: -f2 fields", "620a"],
    ["cut -c1,3 --out='é' bytes", "61c3a9630a"],
  ] as const) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected, script);
  }
});
