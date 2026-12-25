import assert from "node:assert/strict";
import test from "node:test";
import { predicateCommands } from "../../src/commands/predicates.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

const cases = [
  ["$'\\xff' = $'\\xfe'", 1],
  ["$'\\xff' == $'\\xfe'", 1],
  ["$'\\xff' != $'\\xfe'", 0],
  ["$'\\xfe' '<' $'\\xff'", 0],
  ["$'\\xff' '>' $'\\xfe'", 0],
  ["$'\\xff' = '�'", 1],
  ["'�' != $'\\xff'", 0],
  ["'�' '<' $'\\xff'", 0],
  ["$'\\xff' = $'\\xff'", 0],
  ["$'\\xff' != $'\\xff'", 1],
  ["$'\\xff' '<' $'\\xff'", 1],
  ["$'\\xff' '<' $'\\xffx'", 0],
  ["! $'\\xff' = $'\\xfe'", 0],
  ["$'\\xff' != $'\\xfe' -a present", 0],
  ["$'\\xff' = $'\\xfe' -o ''", 1],
  ["'(' $'\\xff' != $'\\xfe' ')'", 0],
  ["-l $'\\xff' -eq 1", 0],
  ["1 -eq -l $'\\xfe'", 0],
  ["-l $'\\xff' -eq -l $'\\xfe'", 0],
  ["-l $'\\xff' -lt -l '�'", 0],
  ["! -l $'\\xff' -eq 1", 1],
  ["'(' -l $'\\xff' -eq 1 ')'", 0],
  ["'é' = $'\\xc3\\xa9'", 0],
  ["'é' != 'ê'", 0],
  ["'é' '<' 'ê'", 0],
  ["'a' '<' 'b'", 0],
  ["'a' '>' 'b'", 1],
  ["-l 'é' -eq 2", 0],
] as const;

for (const command of ["test", "["]) {
  for (const dispatch of ["ordinary", "command", "logical"]) {
    test(`${command} preserves operand bytes through ${dispatch} dispatch`, async () => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(predicateCommands()) });
      try {
        for (const [expression, expected] of cases) {
          const predicate = dispatch === "logical" ? `'(' ${expression} ')' -a present` : expression;
          const source = `${dispatch === "command" ? "command " : ""}${command} ${predicate}${command === "[" ? " ]" : ""}`;
          const result = await shell.exec(source, { env: { LC_ALL: "C" } });
          assert.equal(result.exitCode, expected, source);
          assert.equal(result.stdout, "", source);
          assert.equal(result.stderr, "", source);
        }
      } finally { await shell.dispose(); }
    });
  }
}
