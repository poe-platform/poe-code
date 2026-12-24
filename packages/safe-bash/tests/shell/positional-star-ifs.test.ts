import assert from "node:assert/strict";
import { test } from "node:test";
import { getCommandArguments } from "../../src/contracts/command.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("plain quoted star assignments do not build interleaved positional lists", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const flatMap = Array.prototype.flatMap;
  let slots = 0;
  context.after(() => { Array.prototype.flatMap = flatMap; });
  Array.prototype.flatMap = new Proxy(flatMap, {
    apply(target, receiver, args) {
      const result = Reflect.apply(target, receiver, args);
      if (receiver.length === 64 && receiver[0] === "1" && receiver[63] === "64") slots += result.length;
      return result;
    }
  });
  const result = await shell.exec('set -- {1..64}; for i in {1..4}; do value="$*"; done; args "$value"');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
    JSON.stringify([Array.from({ length: 64 }, (_, index) => String(index + 1)).join(" ")]), "", 0,
  ]);
  assert.equal(slots, 0, "plain positional joins must not allocate an interleaved list");
});

test("quoted star assignments reflect empty arguments, IFS, shift and replacement", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    set -- '' a '' b ''; first="$*"
    IFS=:unused; second="$*"
    shift; third="$*"
    shift 2; fourth="$*"
    IFS=; fifth="$*"
    set -- new '' values; sixth="$*"
    unset IFS; seventh="$*"
    set --; eighth="$*"
    args "$first" "$second" "$third" "$fourth" "$fifth" "$sixth" "$seventh" "$eighth"
  `);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
    JSON.stringify([" a  b ", ":a::b:", "a::b:", "b:", "b", "newvalues", "new  values", ""]), "", 0,
  ]);
});

for (const maxExpansionBytes of [256, 1024]) {
  test(`plain quoted star retains joined-value accounting with ${maxExpansionBytes} bytes`, async context => {
    const { shell, commands } = setup({ limits: { maxExpansionBytes } });
    context.after(() => shell.dispose());
    let admitted = false;
    commands.register({ name: "mark", execute() { admitted = true; return { exitCode: 0 }; } });
    const first = "a".repeat(64), second = "b".repeat(64);
    const execution = shell.exec(`set -- ${first} ${second}; mark; value="$*"; args "$value"`);
    if (maxExpansionBytes === 256) {
      await assert.rejects(execution, error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    } else {
      const result = await execution;
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [JSON.stringify([`${first} ${second}`]), "", 0]);
    }
    assert.equal(admitted, true, "the positional arguments fit before joining them");
  });
}

for (const length of [1, 32768]) {
  test(`quoted star does not materialize ${length} IFS characters`, async context => {
    const ifs = ":" + "界".repeat(length - 1);
    const { shell } = setup({ env: { IFS: ifs, LC_ALL: "en_US.UTF-8" } });
    context.after(() => shell.dispose());
    const from = Array.from;
    let slots = 0;
    context.mock.method(Array, "from", function (this: ArrayConstructor, ...args: Parameters<typeof Array.from>) {
      const result = Reflect.apply(from, this, args);
      if (args[0] === ifs) slots += result.length;
      return result;
    });
    const result = await shell.exec('set -- a b; for i in {1..4}; do value="$*"; done; args "$value"');
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['["a:b"]', "", 0]);
    assert.equal(slots, 0, "joining positional parameters must not allocate the unused IFS suffix");
  });
}

for (const [name, assignment, locale, separator] of [
  ["unset", "unset IFS", "en_US.UTF-8", [32]],
  ["empty", "IFS=", "en_US.UTF-8", []],
  ["ASCII", "IFS=:unused", "en_US.UTF-8", [58]],
  ["multibyte", "IFS=éunused", "en_US.UTF-8", [195, 169]],
  ["astral", "IFS=🙂unused", "en_US.UTF-8", [240, 159, 153, 130]],
  ["byte locale", "IFS=éunused", "C", [195]],
  ["POSIX locale", "IFS=🙂unused", "POSIX", [240]],
  ["raw byte", String.raw`IFS=$'\xffunused'`, "en_US.UTF-8", [255]],
  ["raw suffix", String.raw`IFS=$'é\xff'`, "en_US.UTF-8", [195, 169]],
] as const) {
  test(`quoted star joins with the first IFS character: ${name}`, async context => {
    const { shell } = setup({ env: { LC_ALL: locale } });
    context.after(() => shell.dispose());
    shell.register({ name: "inspect", async execute(command) {
      await command.stdout.write(getCommandArguments(command).bytes(0)!);
      return { exitCode: 0 };
    } });
    const result = await shell.exec(`${assignment}; set -- a b; value="$*"; inspect "$value"`);
    assert.deepEqual([result.stderr, result.exitCode], ["", 0]);
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(97, ...separator, 98));
  });
}

test("quoted star preserves raw positional values after shift", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  shell.register({ name: "inspect", async execute(command) {
    await command.stdout.write(getCommandArguments(command).bytes(0)!);
    return { exitCode: 0 };
  } });
  const result = await shell.exec(String.raw`IFS=$'\xfeunused'; set -- discard $'\xff' '' b; shift; value="$*"; inspect "$value"`);
  assert.deepEqual([result.stderr, result.exitCode], ["", 0]);
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, 254, 254, 98));
});
