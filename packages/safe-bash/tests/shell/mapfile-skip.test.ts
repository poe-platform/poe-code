import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { setup } from "./helpers.js";

test("mapfile skips a large header within the retained row expansion budget", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/rows", new TextEncoder().encode("x".repeat(500_000) + "\nok\n"));
  const result = await shell.exec('mapfile -s 1 -n 1 -t a </rows; args "${a[0]}"', {
    limits: { maxExpansionBytes: 100_000 },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["ok"]');
});

test("mapfile decoder work does not grow with discarded header size", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const counts: number[] = [];
  for (const length of [100, 500_000]) {
    await writeFuseFile(fs, "/rows", new TextEncoder().encode("x".repeat(length) + "\nok\n"));
    const decode = TextDecoder.prototype.decode;
    let decoded = 0;
    TextDecoder.prototype.decode = function (input, options) {
      decoded += input?.byteLength ?? 0;
      return decode.call(this, input, options);
    };
    try {
      const result = await shell.exec('mapfile -s 1 -n 1 -t a </rows; args "${a[0]}"');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["ok"]');
    } finally {
      TextDecoder.prototype.decode = decode;
    }
    counts.push(decoded);
  }
  context.diagnostic(`decoded bytes for small and large headers: ${counts.join(", ")}`);
  assert.equal(counts[1], counts[0]);
});

for (const delimiter of ["\n", "|", "\0"]) {
  for (const streaming of [false, true]) {
    test(`mapfile skip preserves callbacks and shared descriptor position: delimiter=${JSON.stringify(delimiter)}, streaming=${streaming}`, async context => {
      const { shell, fs } = setup();
      context.after(() => shell.dispose());
      const header = new Uint8Array(2050).fill(255);
      if (delimiter !== "\0") header[10] = 0;
      const rows = new TextEncoder().encode(`${delimiter}${delimiter}one${delimiter}two${delimiter}tail\nrest\n`);
      const bytes = new Uint8Array(header.length + rows.length);
      bytes.set(header);
      bytes.set(rows, header.length);
      await writeFuseFile(fs, "/rows", bytes);
      const stdin = { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += 1023) {
          yield bytes.subarray(offset, offset + 1023);
        }
      } };
      const flag = delimiter === "\n" ? "" : delimiter === "\0" ? "-d ''" : "-d '|'";
      const result = await shell.exec(`exec 3${streaming ? "<&0" : "</rows"}; exec 4<&3;
        cb() { read -ru4 tail; args "$1" "$2" "$tail"; }
        mapfile -u3 -s2 -n2 -O3 -C cb -c2 ${flag} a;
        read -ru3 rest; args "\${!a[@]}" "\${a[@]}" "$rest"`, streaming ? { stdin } : {});
      const suffix = delimiter === "\0" ? "" : delimiter;
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify(["4", `two${suffix}`, "tail"])
        + JSON.stringify(["3", "4", `one${suffix}`, `two${suffix}`, "rest"]));
    });
  }
}

for (const tail of ["", "unterminated", "\0", "\n"]) {
  test(`mapfile skips through EOF without retaining a row: ${JSON.stringify(tail)}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec('a=(old); cb() { say unexpected; }; mapfile -s3 -C cb -c1 a; args "$?" "${a[@]}"; pass', {
      stdin: { async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode("header\n");
        yield new Uint8Array(0);
        yield new TextEncoder().encode(tail);
      } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["0"]');
  });
}

for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) {
  test(`mapfile skip preserves ${limit} accounting across chunks`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const stdin = { async *[Symbol.asyncIterator]() {
      yield Uint8Array.of(255, 0);
      yield Uint8Array.of(255, 10);
    } };
    const result = await shell.exec("mapfile -s1 a", { stdin, limits: { [limit]: 4 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    await assert.rejects(shell.exec("mapfile -s1 a", { stdin, limits: { [limit]: 3 } }), {
      name: "ShellLimitError", limit,
    });
  });
}

for (const emptyChunks of [false, true]) {
  test(`mapfile skip remains cancellable while scanning ${emptyChunks ? "empty chunks" : "a large chunk"}`, async context => {
    const budget = new Budget(defaultLimits);
    const reason = new Error("cancel skipped header");
    const input = new ShellInput({ async *[Symbol.asyncIterator]() {
      if (emptyChunks) {
        for (let index = 0; index < 1024; index++) yield new Uint8Array(0);
      } else yield new Uint8Array(16_384).fill(255);
    } }, budget);
    context.after(async () => {
      try { await input.close(); } catch (error) { assert.equal(error, reason); }
      budget.close();
      budget.values.close();
    });
    let checkpoints = 0;
    registerYieldCheckpoint(input.signal, () => {
      if (++checkpoints === 2) budget.controller.abort(reason);
    });
    await assert.rejects(input.skipMapfileRecord(10), error => error === reason);
    assert.equal(checkpoints, 2);
    assert.ok(input.position < 16_384);
  });
}
