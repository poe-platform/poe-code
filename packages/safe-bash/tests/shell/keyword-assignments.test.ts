import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { standardCommands } from "../../src/commands/index.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21 results, LC_ALL=C; no reference processes in tests.
for (const [name, source, stdout, mode] of [
  ["function arguments", 'set -k; f(){ echo "$mode $#"; }; f mode=live', "live 0\n", undefined],
  ["temporary binding", 'mode=outer; set -k; f(){ echo "$mode $#"; mode=changed; }; f mode=live; echo "$mode"', "live 0\nouter\n", "outer"],
  ["quoted literals", `set -k; f(){ printf '<%s>\\n' "$mode" "$@"; }; f 'mode=single' "mode=double" mode="two words"`, "<two words>\n<mode=single>\n<mode=double>\n", undefined],
  ["interspersed assignments", `set -o keyword; f(){ printf '<%s>\\n' "$mode" "$@"; }; mode=prefix f one mode=live two mode+=ly`, "<lively>\n<one>\n<two>\n", undefined],
  ["disabled option", 'set -k; set +k; f(){ echo "$mode $# $1"; }; f mode=live', " 1 mode=live\n", undefined],
  ["expanded argument stays literal", `argument=mode=literal; set -k; f(){ printf '<%s>\\n' "$mode" "$@"; }; f "$argument" mode=live`, "<live>\n<mode=literal>\n", undefined],
  ["command environment", `mode=outer; set -k; bash -c 'echo "$mode $#"' child mode=live; echo "$mode"`, "live 0\nouter\n", "outer"],
  ["pipeline arguments", 'set -k; echo one mode=live two | cat', "one two\n", undefined],
] as const) {
  test(`keyword assignments: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source, { onState() {} });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
    assert.equal(result.state?.variables?.mode, mode);
    assert.equal(result.state?.exported?.includes("mode"), false);
  });
}
