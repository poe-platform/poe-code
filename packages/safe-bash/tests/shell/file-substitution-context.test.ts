import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

// Expected GNU Bash behavior; tests do not invoke a native reference shell.
for (const [name, source, stdout, stderr = ""] of [
  ["direct file targets expand once in the caller",
    'echo first >row0; echo second >row1; i=0; a=$(<"row$((i++))"); b=$(<"row$((i++))"); echo "$a $b $i"',
    "first second 2\n"],
  ["direct file target assignments persist",
    'echo data >input; value=$(<"${file:=input}"); echo "$value $file"',
    "data input\n"],
  ["direct file targets see the caller subshell level",
    'echo caller >row0; echo child >row1; value=$(<"row${BASH_SUBSHELL}"); echo "$value"',
    "caller\n"],
  ["ordinary command substitutions keep filename side effects isolated",
    'echo first >row0; echo second >row1; i=0; a=$(cat "row$((i++))"); b=$(cat "row$((i++))"); echo "$a $b $i"',
    "first first 0\n"],
  ["ordinary command substitutions keep fatal expansion isolated",
    'data=$(cat "${input:?required}"); echo published',
    "published\n", "shell: line 1: input: required\n"],
  ["ambiguous direct file targets remain nonfatal substitution failures",
    'data=keep; files="one two"; data=$(<$files); echo "<$data> $?"',
    "<> 1\n", "shell: line 1: Ambiguous redirect\n"],
] as const) {
  test(name, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of [...basicCommands(), ...streamCommands()]) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, stderr);
  });
}

test("fatal direct file target expansion stops the caller before overwriting output", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec('echo keep >report; data=$(<"${input:?required}"); echo "$data" >report; echo published');
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "shell: line 1: input: required\n");
  assert.equal(result.exitCode, 127);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/report")), "keep\n");
});
