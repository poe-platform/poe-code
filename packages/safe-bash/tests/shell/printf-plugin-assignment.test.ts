import assert from "node:assert/strict";
import test from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import { createPrintfCommand, printfCommand, printfCommands } from "../../src/commands/printf/index.js";

const registrations = [
  ["plugin", (shell: Shell) => shell.use(printfCommands())],
  ["factory", (shell: Shell) => shell.register(createPrintfCommand())],
  ["limited plugin", (shell: Shell) => shell.use(printfCommands({ limits: { maxWidth: 4, maxPrecision: 2 } }))],
  ["singleton", (shell: Shell) => shell.register(printfCommand)],
  ["preset", (shell: Shell) => shell.use(agentCommands())],
] as const;

for (const middleware of [false, true]) {
  for (const [registration, register] of registrations) {
    for (const [source, stdout] of [
      ["printf -v value '%s' word; status=$?; printf '%s|%s' \"$status\" \"$value\"", "0|word"],
      ["printf 'é%n' count; status=$?; printf '|%s|%s' \"$status\" \"$count\"", "é|0|2"],
      ["a=(old keep); printf -v 'a[1]' '%s' word; status=$?; printf '%s|%s|%s' \"$status\" \"${a[0]}\" \"${a[1]}\"", "0|old|word"],
      ["printf -vvalue 'é%n' count; status=$?; printf '%s|%s|%s' \"$status\" \"$value\" \"$count\"", "0|é|2"],
      ["a=(old keep); command printf 'é%n' a; status=$?; printf '|%s|%s|%s' \"$status\" \"${a[0]}\" \"${a[1]}\"", "é|0|2|keep"],
      ["builtin printf -v value '%4.2s%n' word count; status=$?; printf '%s|%s|%s' \"$status\" \"$value\" \"$count\"", "0|  wo|4"],
    ] as const) {
      test(`printf ${registration} assignment (middleware=${middleware}): ${source}`, async t => {
        const fs = createMemoryFuseFileSystem();
        const shell = register(new Shell({ fs, env: { LC_ALL: "C.UTF-8" } }));
        t.after(async () => { await shell.dispose(); await fs.destroy(); });
        if (middleware) shell.use((_context, next) => next());
        const result = await shell.exec(source);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, stdout);
      });
    }
  }

  for (const format of ["%5s", "%.3s", "%4s%n", "%.2s%n"]) {
    for (const assign of [false, true]) {
      test(`printf plugin retains limits (middleware=${middleware}, assign=${assign}): ${format}`, async t => {
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs }).use(printfCommands({ limits: { maxWidth: 3, maxPrecision: 1 } }));
        t.after(async () => { await shell.dispose(); await fs.destroy(); });
        if (middleware) shell.use((_context, next) => next());
        const result = await shell.exec(`printf ${assign ? "-v value " : ""}'${format}' word count`);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "printf: format width or precision is too large\n");
      });
    }
  }

  test(`custom printf replacement retains ownership (middleware=${middleware})`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(printfCommands()).register({
      name: "printf",
      async execute(context) {
        await context.stdout.write(new TextEncoder().encode(context.args.join("|")));
        return { exitCode: 42 };
      },
    }, { replace: true });
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    if (middleware) shell.use((_context, next) => next());
    for (const source of ["printf -v value %s word", "printf %n count"]) {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 42);
      assert.equal(result.stdout, source.split(" ").slice(1).join("|"));
      assert.equal(result.stderr, "");
    }
  });
}

for (const length of [1023, 1024, 16383, 16384]) {
  test(`printf plugin preserves ${length}-byte assignment and count boundaries`, async t => {
    const fs = createMemoryFuseFileSystem();
    const payload = "a".repeat(length - 2) + "é";
    const shell = new Shell({ fs, env: { LC_ALL: "C.UTF-8", payload } }).use(printfCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const result = await shell.exec('printf -v value "%s%n" "$payload" count; status=$?; printf "%s|%s|%s" "$status" "$value" "$count"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(`0|${payload}|${length}`));
  });
}
