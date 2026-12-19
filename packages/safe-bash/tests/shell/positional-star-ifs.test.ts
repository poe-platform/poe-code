import assert from "node:assert/strict";
import { test } from "node:test";
import { getCommandArguments } from "../../src/contracts/command.js";
import { setup } from "./helpers.js";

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
