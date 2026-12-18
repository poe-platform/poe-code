import { recordedNative } from "../helpers/recorded-native.js";
import assert from "node:assert/strict";

import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { evaluateArithmeticReferences, prepareArithmetic, type ArithmeticReferences } from "../../src/shell/arithmetic.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { evaluateArithmeticSync, evaluateArithmeticSyncNonZero, evaluateArithmeticSyncString } from "../../src/shell/sync-extra-evaluators.js";
import { bashExecutable } from "../helpers/bash-oracle.js";
import { setup } from "./helpers.js";

for (const [expression, stdout, diagnostic] of [
  ["x=1, 09", "1:1\n", "value too great for base"],
  ["x++, 1+", "1:1\n", "operand expected"],
  ["x=1, 1/0", "1:1\n", "division by 0"],
  ["09, x=1", "1:0\n", "value too great for base"],
  ["x=1, 2", "0:1\n", ""],
  ["x++, x++, 09, x++", "1:2\n", "value too great for base"],
  ["x++, 09, x++", "1:1\n", "value too great for base"],
  ["09, x++, 2", "1:0\n", "value too great for base"],
  ["x++, 0 && (x++, 09)", "1:1\n", "value too great for base"],
  ["x++, 1 || (x++, 09)", "1:1\n", "value too great for base"],
  ["x++, (1 ? 2 : x++), 09", "1:1\n", "value too great for base"],
] as const) {
  test(`arithmetic comma preserves completed writes: ${expression}`, async context => {
    const source = `x=0; (( ${expression} )); echo "$?:$x"`;
    const native = recordedNative(import.meta.url, 0, bashExecutable, ["--noprofile", "--norc", "-c", source], {
      encoding: "utf8", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, timeout: 2000,
    });
    assert.ifError(native.error);
    assert.equal(native.status, 0);
    assert.equal(native.stdout, stdout);
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, native.stdout);
    assert.equal(result.exitCode, native.status);
    if (diagnostic) {
      assert.ok(native.stderr.includes(diagnostic), native.stderr);
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
    } else assert.equal(result.stderr, native.stderr);
  });
}

for (const [route, body] of [
  ["expanded command", '(( $expression ))'],
  ["expansion", 'value=$(( x++, 09 ))'],
  ["let", 'let "x++, 09"'],
  ["loop initializer", 'for (( x++, 09; 0; )); do :; done'],
] as const) {
  test(`malformed comma operand retains writes in ${route}`, async context => {
    const source = `x=0; expression='x++, 09'; trap 'echo "$x"' EXIT; ${body}`;
    const native = recordedNative(import.meta.url, 1, bashExecutable, ["--noprofile", "--norc", "-c", source], {
      encoding: "utf8", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, timeout: 2000,
    });
    assert.ifError(native.error);
    assert.equal(native.stdout, "1\n");
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, native.stdout);
    assert.equal(result.exitCode, native.status);
    assert.ok(result.stderr.includes("value too great for base"), result.stderr);
  });
}

for (const evaluate of [evaluateArithmeticSync, evaluateArithmeticSyncString, evaluateArithmeticSyncNonZero, evaluateArithmeticReferences]) {
  test(`${evaluate.name} preserves cached comma writes exactly once`, async () => {
    const variables: Record<string, string> = { x: "0" };
    const writes: Array<[string, string]> = [];
    const references: ArithmeticReferences = {
      resolve: name => name,
      read: name => variables[name],
      write(name, value) { writes.push([name, value]); variables[name] = value; },
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(async () => evaluate(prepareArithmetic("x++, 09"), references, new ParseBudget()), /value too great for base/);
    }
    assert.deepEqual(writes, [["x", "1"], ["x", "2"]]);
  });
}

for (const [expression, exitCode, stdout, diagnostic] of [
  ["a[1/0]", 1, "", '1/0: division by 0 (error token is "0")'],
  ["a[09]=7", 1, "", '09: value too great for base (error token is "09")'],
  ["1/0", 0, "after\n", '((: 1/0 : division by 0 (error token is "0 ")'],
  ["0 && a[1/0]", 0, "after\n", ""],
  ["a[0]", 0, "after\n", ""],
] as const) test(`arithmetic subscript failure: ${expression}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec(`a=(4 5)\n(( ${expression} ))\necho after`);
  assert.equal(result.exitCode, exitCode);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, diagnostic ? `shell: line 2: ${diagnostic}\n` : "");
});

for (const [expression, exitCode, stdout] of [
  ["i++, a[0]=8, a[1/0]=7, i++", 1, "1:8 5\n"],
  ["i++, a[09]=7, i++", 1, "1:4 5\n"],
  ["a[i++ / 0]=7", 1, "1:4 5\n"],
  ["i++, 1/0", 0, "after\n1:4 5\n"],
  ["0 && a[i++ / 0]", 0, "after\n0:4 5\n"],
  ["a[i++]=7", 0, "after\n1:7 5\n"],
] as const) test(`arithmetic subscript mutations: ${expression}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const source = `a=(4 5); i=0; trap 'echo "$i:\${a[*]}"' EXIT\n(( ${expression} ))\necho after`;
  const result = await shell.exec(source);
  assert.equal(result.exitCode, exitCode);
  assert.equal(result.stdout, stdout);
});

for (const [name, initialization, expression, expected] of [
  ["intermediate overflow", "z=1000; x=0", "x += 1, (z * 100000) + 1", "1:0:10 20 30 40"],
  ["array assignment overflow", "big=100000000", "i++, arr[i] += big", "0:1:10 100000020 30 40"],
  ["negative index", "i=-1", "x += 1, arr[i]", "1:-1:10 20 30 40"],
  ["index becomes negative", "i=0", "i--, arr[i] += 5", "0:-1:10 20 30 45"],
  ["earlier array mutation", "i=-1", "arr[0]++, x++, arr[i]", "1:-1:11 20 30 40"],
  ["nested comma", "i=-1; z=1000", "x += 1, (x += 2, (z * 100000) + arr[i])", "3:-1:10 20 30 40"],
  ["recursive subscript value", "i='j+1'; j=0", "x++, arr[i]", "1:j+1:10 20 30 40"],
  ["zero divisor", "z=0", "x++, 1 / z", "1:0:10 20 30 40"],
] as const) {
  for (const [route, body] of [
    ["command", `(( ${expression} ))`],
    ["expansion", `value=$(( ${expression} ))`],
    ["loop initializer", `for (( ${expression}; 0; )); do :; done`],
    ["loop condition", `for (( ; ${expression}; )); do break; done`],
    ["loop update", `for ((turn=0; turn<1; ${expression}, turn++)); do :; done`],
    ["expanded command", `(( $expression ))`],
  ] as const) {
    // An expansion error exits the shell; EXIT observes already committed effects.
    const source = `arr=(10 20 30 40); x=0; i=0; ${initialization}; expression='${expression}'; trap 'echo "$x:$i:\${arr[*]}"' EXIT; ${body}`;
    for (const limits of [{}, { maxExpansionBytes: 65536 }]) {
      test(`arithmetic fallback commits effects once: ${name}, ${route}, ${JSON.stringify(limits)}`, async context => {
        const { shell, commands } = setup({ limits });
        for (const command of basicCommands()) commands.register(command);
        context.after(() => shell.dispose());
        const native = recordedNative(import.meta.url, 2, bashExecutable, ["--noprofile", "--norc", "-c", source], {
          encoding: "utf8", env: { LC_ALL: "C", BASH_ENV: "/dev/null" }, timeout: 2000,
        });
        assert.ifError(native.error);
        assert.equal(native.signal, null);
        assert.equal(native.stdout, `${expected}\n`);
        const result = await shell.exec(source);
        assert.equal(result.stdout, native.stdout);
        assert.equal(result.exitCode, native.status);
        if (name === "zero divisor") assert.match(result.stderr, /division by 0/);
        else assert.equal(result.stderr, "");
      });
    }
  }
}

for (const index of [-5n, 9223372036854775808n]) {
  test(`invalid array index ${index} preserves earlier effects exactly once`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`arr=(10 20); i=${index}; x=0; (( x++, arr[i] )); say "$?:$x"`);
    assert.equal(result.stdout, "1:1\n");
    assert.match(result.stderr, /index outside 0\.\.9223372036854775807/);
    assert.equal(result.exitCode, 0);
  });
}

for (const [name, evaluate, expected] of [
  ["bigint", evaluateArithmeticSync, 100000001n],
  ["status", evaluateArithmeticSyncNonZero, true],
  ["string", evaluateArithmeticSyncString, "100000001"],
] as const) {
  test(`arithmetic ${name} falls back once after small-integer overflow`, () => {
    const variables: Record<string, string> = { x: "0", z: "1000" };
    const writes: Array<[string, string]> = [];
    let reads = 0;
    const references: ArithmeticReferences = {
      resolve: name => name,
      read: name => { reads++; return variables[name]; },
      write(name, value) { writes.push([name, value]); variables[name] = value; },
    };
    const value = evaluate(prepareArithmetic("x += 1, (z * 100000) + 1"), references, new ParseBudget());
    assert.equal(value, expected);
    assert.deepEqual(writes, [["x", "1"]]);
    assert.equal(reads, 4, "one speculative read and one fallback read per operand");
  });
}
