import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const source of [
  'echo "${payload// /}"',
  'pattern=" "; x=${payload//$pattern/}; echo "$x"',
  'values=("$payload"); for ((i=0;i<2;i++)); do echo "${values[@]// /}"; done',
]) {
  test(`dense literal deletions retain only surviving spans: ${source}`, async context => {
    const payload = "first" + " ".repeat(4096) + "last";
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { payload } });
    for (const command of basicCommands()) shell.commands.register(command);
    const split = String.prototype.split;
    let slots = 0;
    context.mock.method(String.prototype, "split", function(this: string, separator: string, limit?: number) {
      const result = Reflect.apply(split, this, [separator, limit]);
      if (String(this) === payload && separator === " ") slots += result.length;
      return result;
    });
    try {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, source.startsWith("values=") ? "firstlast\nfirstlast\n" : "firstlast\n");
      assert.equal(slots, 0, "deletion must not allocate a split entry for each match");
    } finally { await shell.dispose(); }
  });
}

for (const [payload, pattern, replacement, expected] of [
  ["first   last", " ", "", "firstlast"],
  [" first  middle last ", " ", "", "firstmiddlelast"],
  ["firstlast", " ", "", "firstlast"],
  ["", " ", "", ""],
  ["    ", " ", "", ""],
  ["ababfirstabablastab", "ab", "", "firstlast"],
  ["aaaaa", "aa", "", "a"],
  ["aaaaa", "aa", "X", "XXa"],
  ["a a", " ", "$", "a$a"],
  ["a  a", " ", "$$", "a$$$$a"],
  ["a  a", " ", "$&$`$'$1", "a$&$`$'$1$&$`$'$1a"],
] as const) {
  test(`literal replacement preserves text: ${JSON.stringify([payload, pattern, replacement])}`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { payload, pattern, replacement } });
    let observed: readonly string[] | undefined;
    shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
    try {
      const result = await shell.exec('shopt -u patsub_replacement; value=${payload//"$pattern"/$replacement}; observe "$value"');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(observed, [expected]);
    } finally { await shell.dispose(); }
  });
}
