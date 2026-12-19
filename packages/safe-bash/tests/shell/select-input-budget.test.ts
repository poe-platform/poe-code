import assert from "node:assert/strict";
import test from "node:test";
import { getCommandArguments } from "../../src/contracts/index.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";
import { shellValueBytes } from "../../src/contracts/value.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const rows of [1, 4096]) test(`select releases each response with ${rows} answers per chunk`, async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const stdin = { async *[Symbol.asyncIterator]() {
    for (let i = 0; i < 4096; i += rows) yield new TextEncoder().encode("1\n".repeat(rows));
    yield new TextEncoder().encode("2\n");
  } };
  const result = await shell.exec('PS3=""; select item in again finish; do if [[ $item == finish ]]; then break; fi; done; args "$item" "$REPLY"', {
    stdin, limits: { maxExpansionBytes: 2 * 1024 * 1024 },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '["finish","2"]');
  assert.equal(result.stderr, "1) again\n2) finish\n");
});

test("select retains raw replies and choices after response storage is released", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  shell.register({ name: "raw", async execute(context) {
    const args = getCommandArguments(context);
    for (let index = 0; index < args.values.length; index++) await context.stdout.write(args.bytes(index)!);
    return { exitCode: 0 };
  } });
  const reply = new Uint8Array(1300).fill(254);
  const stdin = { async *[Symbol.asyncIterator]() {
    yield reply;
    yield Uint8Array.of(92);
    yield Uint8Array.of(10, 0, 10, 49, 10);
  } };
  const result = await shell.exec("PS3=''; select item in $'\\377'; do if [[ $REPLY == 1 ]]; then break; fi; saved=$REPLY; done; raw \"$saved\" \"$item\" \"$REPLY\"", {
    stdin,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdoutBytes, Uint8Array.from([...reply, 255, 49]));
});

test("select still charges an oversized individual response", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec('PS3=""; select item in a; do break; done', {
    stdin: "1".repeat(8192) + "\n", limits: { maxExpansionBytes: 8192 },
  }), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});

test("select charges the consumed response independently of the unread chunk", async t => {
  const budget = new Budget(resolveLimits({ maxExpansionBytes: 1024 }));
  t.after(() => budget.close());
  const source = { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("1\n".repeat(1024)); } };
  const input = new ShellInput(source, budget);
  t.after(() => input.close());
  const allocation = budget.values.scope();
  try {
    const line = await input.selectLine(allocation);
    assert.equal(line.terminated, true);
    assert.deepEqual(shellValueBytes(line.value, allocation), Uint8Array.of(49));
  } finally { allocation.close(); }
});
