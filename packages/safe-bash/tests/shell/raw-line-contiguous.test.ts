import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { shellValueText } from "../../src/contracts/value.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const source of ["file", "stdin"]) {
  for (const header of ["", "h\n"]) {
    for (const length of [4096, 60_000]) {
      test(`raw line avoids buffer growth: ${source}, header=${header.length}, bytes=${length}`, async context => {
        const { shell, fs } = setup();
        context.after(() => shell.dispose());
        const value = "a".repeat(length);
        const stdin = `${header}${value}\ntail\n`;
        await writeFuseFile(fs, "/data", new TextEncoder().encode(stdin));
        const read = context.mock.method(fs, "read");
        const set = Uint8Array.prototype.set;
        let growthCopies = 0;
        context.mock.method(Uint8Array.prototype, "set", function(this: Uint8Array, bytes: ArrayLike<number>, offset?: number) {
          if (bytes.length >= 64 && this.length === 2 * bytes.length) growthCopies += bytes.length;
          return set.call(this, bytes, offset);
        });
        const result = await shell.exec(`{ ${header ? "read -r; " : ""}read -r value; code=$?; read -r tail; args "$code" "$value" "$tail"; }${source === "file" ? " </data" : ""}`, {
          ...(source === "stdin" ? { stdin } : {}),
        });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(["0", value, "tail"]), ""]);
        if (source === "file") assert.equal(read.mock.callCount(), 1);
        assert.equal(growthCopies, 0);
      });
    }
  }
}

test("raw line fields survive reuse of the first source chunk", async () => {
  const budget = new Budget(defaultLimits);
  const storage = new TextEncoder().encode("é:first\n");
  const input = new ShellInput({ async *[Symbol.asyncIterator]() {
    yield storage;
    storage.set(new TextEncoder().encode("x:second\n"));
    yield storage;
  } }, budget);
  try {
    const first = await input.line(true);
    assert.equal(input.position, 9);
    const second = await input.line(true);
    assert.equal(input.position, 18);
    assert.equal(second.value, "x:second");
    assert.equal(first.value, "é:first");
    assert.deepEqual((await first.fields(":")).map(field => shellValueText(field.value)), ["é", "first"]);
    await first.release();
    await second.release();
  } finally { await input.close(); budget.close(); budget.values.close(); }
});

test("raw lines spanning chunks retain the fallback and unread suffix", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const first = "a".repeat(3000);
  const second = "b".repeat(3000);
  const stdin = { async *[Symbol.asyncIterator]() {
    yield new Uint8Array();
    yield new TextEncoder().encode(first);
    yield new TextEncoder().encode(`${second}\ntail\n`);
  } };
  const result = await shell.exec('read -r value; code=$?; read -r tail; args "$code" "$value" "$tail"', { stdin });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(["0", first + second, "tail"]), ""]);
});
