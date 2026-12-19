import assert from "node:assert/strict";
import test from "node:test";
import { getCommandArguments } from "../../src/contracts/index.js";
import { shellValueBytes } from "../../src/contracts/value.js";
import { ArrayLedger } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

for (const count of [100, 2000]) {
  test(`early-exit for loops prepare ${count} indexed cells only once`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const get = Map.prototype.get;
    let tailReads = 0;
    const samples: number[] = [];
    shell.register({ name: "sample", execute() { samples.push(tailReads); return { exitCode: 0 }; } });
    context.mock.method(Map.prototype, "get", function(this: Map<unknown, unknown>, key: unknown) {
      const value = get.call(this, key);
      if (this.size === count && typeof key === "number" && key > 0 && value?.text?.shellValue !== undefined) tailReads++;
      return value;
    });
    const result = await shell.exec(`a=({1..${count}}); for j in {1..8}; do for x in "\${a[@]}"; do break; done; sample; done; say "$x"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "1\n");
    assert.ok(samples[0]! >= count - 1, "the first loop prepares the complete snapshot");
    assert.deepEqual(samples, Array(8).fill(samples[0]), "later loops must not reread the unchanged tail");
  });
}

test("array loop snapshots preserve sparse order and entry values across mutations", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    a=([8]=tail [2]='' [4]='two words' [6]='*'); IFS=:
    for x in "\${a[@]}"; do args "$x"; a[4]=changed; unset 'a[8]'; a[9]=new; done
    for x in "\${a[@]}"; do args "$x"; done
    a=(); for x in "\${a[@]}"; do args unexpected; done
    a=(first second); for x in "\${a[@]}"; do args "$x"; unset a; a=(replacement); done
    for x in "\${a[@]}"; do args "$x"; done
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '[""]["two words"]["*"]["tail"][""]["changed"]["*"]["new"]["first"]["second"]["replacement"]');
});

test("array loop snapshots keep raw bytes after replacing the binding", async context => {
  const { shell } = setup();
  shell.register({ name: "raw", async execute(command) {
    await command.stdout.write(Uint8Array.of(60));
    await command.stdout.write(shellValueBytes(getCommandArguments(command).values[0]!));
    await command.stdout.write(Uint8Array.of(62));
    return { exitCode: 0 };
  } });
  context.after(() => shell.dispose());
  const result = await shell.exec(`a=([8]=$'\\376' [2]=$'\\377' [4]=''); for x in "\${a[@]}"; do a=(replacement); raw "$x"; done`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(60, 255, 62, 60, 62, 60, 254, 62));
});

for (const limits of [{ maxExpansionBytes: 10 }, { maxExpansionFields: 2 }]) {
  test(`array loop rejects saved values exceeding ${JSON.stringify(limits)} before the body`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let effects = 0;
    shell.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
    const initial = await shell.exec('a=(漢漢 漢漢 third); for x in "${a[@]}"; do break; done', { onState() {} });
    assert.equal(initial.exitCode, 0, initial.stderr);
    await assert.rejects(shell.exec('for x in "${a[@]}"; do effect; break; done', { state: initial.state, limits }), /limit exceeded/);
    assert.equal(effects, 0);
  });
}

test("array loop snapshots release all retained storage at execution teardown", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const ledgers = new Set<ArrayLedger>();
  const reserve = ArrayLedger.prototype.reserve;
  context.mock.method(ArrayLedger.prototype, "reserve", function(this: ArrayLedger, ...args: Parameters<typeof reserve>) {
    ledgers.add(this);
    return reserve.apply(this, args);
  });
  const result = await shell.exec('a=(first second); for i in {1..8}; do for x in "${a[@]}"; do a[1]=$i; break; done; done');
  assert.equal(result.exitCode, 0, result.stderr);
  for (const ledger of ledgers) assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});

test("a cached array loop still reserves its payload before entering the body", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('a[0]=é💡; for x in "${a[@]}"; do say first; break; done; b[0]=é💡; say ready; for x in "${a[@]}"; do say unexpected; break; done', {
    limits: { maxExpansionBytes: 16, maxExpansionFields: 1000 },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "first\nready\n");
  assert.equal(result.stderr, "shell: line 1: indexed array: private payload limit exceeded\n");
});

test("arithmetic mutations invalidate declared indexed array loop snapshots", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('declare -a a=(1 2); for x in "${a[@]}"; do ((a[1]++)); args "$x"; done; for x in "${a[@]}"; do args "$x"; done');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["1"]["2"]["1"]["4"]');
});
