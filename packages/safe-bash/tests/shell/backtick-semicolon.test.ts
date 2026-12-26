import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPrintfCommand } from "../../../safe-bash-command-printf/src/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { parseShell, ShellSyntaxError, ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

const reference = JSON.parse(readFileSync(new URL("./backtick-semicolon-reference.json", import.meta.url), "utf8")) as {
  records: { name: string; source: string; stdout: string; stderr: string; exitCode: number }[];
};

for (const { name, source, ...expected } of reference.records) {
  test(`backtick semicolon recorded Bash behavior: ${name}`, async context => {
    const { shell, commands } = setup();
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    commands.register(createPrintfCommand(), { replace: true });
    const result = await shell.exec(source, { env: { LC_ALL: "C" } });
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, expected);
  });
}

test("unexpected semicolon in dollar substitution remains a parse error", () => {
  assert.throws(() => parseShell("v=$(printf begin; ;); printf after"), ShellSyntaxError);
  assert.throws(() => parseShell("v=`v=$(printf begin; ;)`; printf after"), ShellSyntaxError);
});

test("unexpected semicolon in heredoc backticks remains local to the substitution", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("pass <<EOF\n`printf begin; ;`\nEOF\nsay after");
  assert.equal(result.stdout, "\nafter\n");
  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /command substitution: .*syntax error near unexpected token `;'/u);
});

test("backtick semicolon failure retains substitution depth limits", async context => {
  const { shell } = setup({ limits: { maxSubstitutionDepth: 0 } });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("v=`printf begin; ;`"),
    error => error instanceof ShellLimitError && error.limit === "maxSubstitutionDepth");
});

test("backtick semicolon failure preserves completed input effects in a sourced file", async context => {
  const { shell, fs, commands } = setup();
  context.after(() => shell.dispose());
  commands.register(createPrintfCommand());
  await writeFuseFile(fs, "/case.sh", new TextEncoder().encode(
    'v=`printf saved > /before\nprintf wrong > /wrong; ;`; printf \'[%s]\' "$v"'));
  const result = await shell.exec(". /case.sh");
  assert.equal(result.stdout, "[]");
  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /command substitution: .*syntax error near unexpected token `;'/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/before")), "saved");
  await assert.rejects(statFusePath(fs, "/wrong"), { code: "ENOENT" });
});
