import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

for (const [name, definition, invocation, stdout, contents] of [
  ["comment preserves the redirected file and resumes on the next line", "alias go='echo skipped #'", "go row >output\necho \"file=$(<output)\"", "skipped\nfile=original\n", "original\n"],
  ["comment ignores invalid syntax in the invocation suffix", "alias go='echo skipped #'", "go 'unterminated >output\necho after", "skipped\nafter\n", "original\n"],
  ["comment crosses nested alias frames", "alias inner='echo skipped #'; alias go='inner ignored >output'", "go row >output\necho after", "skipped\nafter\n", "original\n"],
  ["comment-only alias suppresses the invocation", "alias go='#'", "go row >output\necho after", "after\n", "original\n"],
  ["comment stops at the immediate invocation newline", "alias go='echo skipped #'", "go\necho after", "skipped\nafter\n", "original\n"],
  ["nested comment stops at the outer alias newline", "alias inner='echo skipped #'; alias go=$'inner ignored\\necho second'", "go row >output\necho after", "skipped\nafter\n", "second row\n"],
  ["trailing-space alias expands a comment alias", "alias go='echo skipped '; alias comment='#'", "go comment row >output\necho after", "skipped\nafter\n", "original\n"],
  ["comment ends at the invocation EOF", "alias go='echo skipped #'", "go row >output", "skipped\n", "original\n"],
  ["comment ends at a newline within the alias", "alias go=$'echo first # ignored\\necho second'", "go row >output\necho after", "first\nafter\n", "second row\n"],
  ["quoted and escaped hashes remain literal", "alias go=\"echo '#' \\\"#\\\" \\\\# word#hash\"", "go row >output\necho after", "after\n", "# # # word#hash row\n"],
] as const) {
  test(`alias ${name}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    const shell = new Shell({ fs, cwd: "/work" });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`shopt -s expand_aliases; echo original >output; ${definition}\n${invocation}`, { stdin: "" });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), contents);
  });
}
