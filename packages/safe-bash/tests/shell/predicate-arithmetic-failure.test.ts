import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { predicateCommands } from "../../src/commands/predicates.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash results; native execution belongs in ad-hoc verification.
const callers = {
  plain: (command: string) => command,
  function: (command: string) => `probe() { ${command}; printf 'function-after\\n'; }; probe`,
  group: (command: string) => `{ ${command}; printf 'group-after\\n'; }`,
  loop: (command: string) => `for iteration in 1; do ${command}; printf 'loop-after\\n'; done`,
};

for (const form of ["test", "[", "[["]) {
  const predicate = (operand: string) => `${form} -v 'record[${operand}]'${form === "[" ? " ]" : form === "[[" ? " ]]" : ""}`;
  for (const [caller, invoke] of Object.entries(callers)) {
    for (const [operand, diagnostic] of [
      ["i++/0", /division by 0/],
      ["i++,)", /syntax error.*operand expected/],
    ] as const) {
      test(`${form} ${caller} preserves fatal selector arithmetic: ${operand}`, async t => {
        const internalErrors: unknown[] = [];
        const { shell, commands, fs } = setup({ onInternalError: error => { internalErrors.push(error); } });
        t.after(async () => { await shell.dispose(); await fs.destroy(); });
        commands.register(createPrintfCommand());
        for (const command of predicateCommands()) commands.register(command);
        for (const array of ["()", "(one two)"]) {
          const result = await shell.exec(`record=${array}; i=0; ${invoke(predicate(operand))}; printf 'after\\n'`);
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, diagnostic);
          assert.ok(result.stderr.includes(operand), result.stderr);
          assert.equal(result.stderr.trimEnd().split("\n").length, 1);
          assert.deepEqual(internalErrors, []);
        }
      });
    }
  }

  for (const [operand, array, stdout, diagnostic] of [
    ["i++", "()", "after:1:1\n", false],
    ["i++", "(one two)", "after:0:1\n", false],
    ["-5", "()", "after:1:0\n", true],
    ["-5", "(one two)", "after:1:0\n", true],
  ] as const) {
    test(`${form} preserves nonfatal selector results: ${array}[${operand}]`, async t => {
      const internalErrors: unknown[] = [];
      const { shell, commands, fs } = setup({ onInternalError: error => { internalErrors.push(error); } });
      t.after(async () => { await shell.dispose(); await fs.destroy(); });
      commands.register(createPrintfCommand());
      for (const command of predicateCommands()) commands.register(command);
      const result = await shell.exec(`record=${array}; i=0; ${predicate(operand)}; printf 'after:%s:%s\\n' "$?" "$i"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, stdout);
      if (diagnostic) assert.match(result.stderr, /bad array subscript|index outside/);
      else assert.equal(result.stderr, "");
      assert.deepEqual(internalErrors, []);
    });
  }
}

for (const [command, status, diagnostic] of [
  ["test ''", 1, ""],
  ["[ '' ]", 1, ""],
  ["test 1 -eq nope", 2, "integer expression expected"],
  ["[ 1 -eq nope ]", 2, "integer expression expected"],
  ["[ -v record", 2, "missing ']'"],
] as const) {
  test(`predicate failure remains an ordinary command result: ${command}`, async t => {
    const internalErrors: unknown[] = [];
    const { shell, commands, fs } = setup({ onInternalError: error => { internalErrors.push(error); } });
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    for (const definition of predicateCommands()) commands.register(definition);
    const result = await shell.exec(`${command}; printf 'after:%s\\n' "$?"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `after:${status}\n`);
    if (diagnostic) assert.ok(result.stderr.includes(diagnostic), result.stderr);
    else assert.equal(result.stderr, "");
    assert.deepEqual(internalErrors, []);
  });
}
