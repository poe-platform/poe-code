import assert from "node:assert/strict";
import test from "node:test";
import { executionCommands } from "../../../src/commands/execution.js";
import { CommandRegistry, getCommandArguments, writeText } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";

const nulWarning = "xargs: WARNING: a NUL character occurred in the input.  It cannot be passed through in the argument list.  Did you mean to use the --null option?\n";

for (const fixture of [
  { input: "a\0b\n", output: "[prea][a][a][LITERAL]" },
  { input: "\0b\n", output: "[pre][][][LITERAL]" },
  { input: "'a\0b'\n", output: "[prea][a][a][LITERAL]" },
  { input: "a\\\0b\n", output: "[prea][a][a][LITERAL]" },
  { input: "a\0b\0c\n", output: "[prea][a][a][LITERAL]" },
  { input: "a\0b\nc\0d\n", output: "[prea][a][a][LITERAL][prec][c][c][LITERAL]" },
  { input: "a\0b", output: "[prea][a][a][LITERAL]" },
  { input: "a\0b\nz\n", output: "[prea][a][a][LITERAL][prezpost][z-z][z][LITERAL]" },
  { input: "ab\n", output: "[preabpost][ab-ab][ab][LITERAL]" },
  { input: "a\0b\0", options: "-0 -I{}", output: "[preapost][a-a][a][LITERAL][prebpost][b-b][b][LITERAL]", stderr: "" },
  { input: "END\0tail\nnext\n", options: "-E END -I{}", output: "" },
  { input: "a\0b c\0d\0e f", options: "", output: "[pre{}post][{}-{}][{}][LITERAL][a][c][f]" },
  { input: "a\0b:", options: "-d : -I{}", output: "", exitCode: 2, stderr: "xargs: NUL in non-NUL-delimited input is not supported\n" },
]) for (const mode of ["exec", "session"]) {
  test(`xargs truncates expanded replacement arguments at NUL: ${JSON.stringify(fixture)}, ${mode}`, async () => {
    const commands = new CommandRegistry([
      ...executionCommands(() => { assert.fail("Shell must invoke the registered child"); }),
      { name: "capture", async execute(context) {
        const args = getCommandArguments(context);
        for (let index = 0; index < args.values.length; index++) assert.equal(args.bytes(index)!.includes(0), false);
        await writeText(context.stdout, context.args.map(argument => `[${argument}]`).join(""));
        return { exitCode: 0 };
      } },
    ]);
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands });
    try {
      const runner = mode === "session" ? shell.createSession() : shell;
      const result = await runner.exec(`xargs ${fixture.options ?? "-I{}"} capture 'pre{}post' '{}-{}' '{}' LITERAL`, { stdin: fixture.input });
      assert.equal(result.exitCode, fixture.exitCode ?? 0, result.stderr);
      assert.equal(result.stdout, fixture.output);
      assert.equal(result.stderr, fixture.stderr ?? (fixture.input.includes("\0") ? nulWarning : ""));
    } finally { await shell.dispose(); }
  });
}
