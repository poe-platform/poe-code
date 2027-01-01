import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayLedger } from "../../src/shell/arrays/ledger.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { Shell } from "../../src/shell/index.js";

test("retained associative reads restore only requested cells across turns", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, extensions: [arraysExtension()] });
  shell.commands.register(createPrintfCommand());
  const session = shell.createSession();
  const insert = IndexedBinding.prototype.insert;
  const restoreKey = IndexedBinding.prototype.resolveOrInsertKeySync;
  const iterator = Array.prototype[Symbol.iterator];
  try {
    for (const size of [16, 128, 1024]) {
      for (const associative of [false, true]) {
        const setup = `${associative ? "declare -A" : "declare -a"} record=(${Array.from({ length: size }, (_, i) => `[${associative ? "key" : ""}${i}]=value${i}`).join(" ")}); declare -n ref=record`;
        const initialized = await session.exec(`unset record; ${setup}`);
        assert.equal(initialized.exitCode, 0, initialized.stderr);
        const saved = session.state!.arrays!.record!;
        let inserts = 0;
        let restoredKeys = 0;
        let traversals = 0;
        context.mock.method(IndexedBinding.prototype, "insert", function (this: IndexedBinding, ...args: Parameters<typeof insert>) {
          if (this.associative || args[0] > 0) inserts++;
          return insert.apply(this, args);
        });
        context.mock.method(IndexedBinding.prototype, "resolveOrInsertKeySync", function (this: IndexedBinding, ...args: Parameters<typeof restoreKey>) {
          restoredKeys++;
          return restoreKey.apply(this, args);
        });
        Array.prototype[Symbol.iterator] = function (this: unknown[]) {
          if (this === saved.keyOrder) traversals++;
          return iterator.call(this);
        };
        for (const method of ["keys", "values", "entries"] as const) {
          const original = Object[method];
          context.mock.method(Object, method, (object: object) => {
            if (object === saved.elements) traversals++;
            return original(object);
          });
        }
        try {
          const last = `${associative ? "key" : ""}${size - 1}`;
          const missing = associative ? "absent" : "9999";
          for (const [query, expected] of [
            [":", ""],
            [`printf '%s' "\${record[${last}]}"`, `value${size - 1}`],
            [`printf '%s' "\${record[${missing}]}"`, ""],
            [`printf '%s' "\${ref[${last}]}" "\${ref[${last}]}"`, `value${size - 1}value${size - 1}`],
            [`printf '%s' "\${ref[${missing}]}"`, ""],
          ]) {
            const result = await session.exec(query!);
            assert.deepEqual([result.stdout, result.stderr, result.exitCode], [expected, "", 0]);
            assert.equal(session.state!.arrays!.record, saved);
            assert.deepEqual({ inserts, restoredKeys, traversals }, { inserts: 0, restoredKeys: 0, traversals: 0 }, `${associative ? "associative" : "indexed"} ${size}: ${query}`);
          }
        } finally { Array.prototype[Symbol.iterator] = iterator; context.mock.restoreAll(); }
      }
    }
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});

test("partial associative reads preserve byte cells, order and forks through mutation", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, extensions: [arraysExtension()] });
  shell.commands.register(createPrintfCommand());
  const session = shell.createSession();
  try {
    const initialized = await session.exec(String.raw`declare -A record=([gone]=discard [2]=two [$'\xff']=$'\xfd' [first]=word [0]=zero); unset 'record[gone]'; declare -n ref=record; k=$'\xff'`);
    assert.equal(initialized.exitCode, 0, initialized.stderr);
    const saved = session.state!;
    const serialized = JSON.stringify(saved);
    const read = 'printf "%s" "${ref[$k]}" "${ref[2]}" "${ref[absent]}"';
    for (const state of [saved, JSON.parse(serialized)]) {
      const fork = shell.createSession(state);
      try {
        const result = await fork.exec(read);
        assert.deepEqual([Buffer.from(result.stdoutBytes).toString("hex"), result.stderr, result.exitCode], ["fd74776f", "", 0]);
        const mutation = await fork.exec([
          'printf "%s" "${ref[$k]}" "${ref[$k]}"',
          '(record[$k]=child)',
          'unset "record[2]"',
          'record[2]=again',
          String.raw`ref[$k]+=$'\xfe'`,
          'record[new]=added',
          'printf "%s\\n" "${!ref[@]}" "${ref[@]}"',
        ].join("; "));
        assert.deepEqual([Buffer.from(mutation.stdoutBytes).toString("hex"), mutation.stderr, mutation.exitCode], [
          "fdfdff0a" + Buffer.from("first\n0\n2\nnew\n").toString("hex") + "fdfe0a" + Buffer.from("word\nzero\nagain\nadded\n").toString("hex"), "", 0,
        ]);
        const unchanged = await session.exec(read);
        assert.deepEqual([Buffer.from(unchanged.stdoutBytes).toString("hex"), unchanged.stderr, unchanged.exitCode], ["fd74776f", "", 0]);
        assert.equal(JSON.stringify(saved), serialized);
      } finally { await fork.dispose(); }
    }
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});

test("lazy associative cells keep bounded reservations and release them after each turn", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, extensions: [arraysExtension()] });
  const session = shell.createSession();
  const ledgers = new Set<ArrayLedger>();
  const reserve = ArrayLedger.prototype.reserve;
  context.mock.method(ArrayLedger.prototype, "reserve", function (this: ArrayLedger, ...args: Parameters<typeof reserve>) {
    ledgers.add(this);
    return reserve.apply(this, args);
  });
  const samples: number[][] = [];
  shell.register({ name: "sample", execute() {
    const used = [0, 0, 0, 0, 0, 0, 0];
    for (const ledger of ledgers) ledger.snapshot().used.forEach((value, index) => { used[index]! += value; });
    samples.push(used);
    return { exitCode: 0 };
  } });
  try {
    assert.equal((await session.exec("declare -A record=([one]=value [two]=other)")).exitCode, 0);
    for (let turn = 0; turn < 3; turn++) {
      samples.length = 0;
      const result = await session.exec(': "${record[one]}"; sample; : "${record[one]}" "${record[absent]}"; sample; : "${record[two]}"; sample; record[one]=changed; unset "record[two]"');
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
      assert.equal(samples.length, 3);
      assert.deepEqual(samples[1]!.slice(0, 4), samples[0]!.slice(0, 4), "repeated and missing reads retain no additional cells");
      if (turn === 0) assert.ok(samples[2]![2]! > samples[1]![2]!, "reading another cell reserves its payload");
      for (const ledger of ledgers) assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0], "turn teardown releases all live reservations");
    }
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});
