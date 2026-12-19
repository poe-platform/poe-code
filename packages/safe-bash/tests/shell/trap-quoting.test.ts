import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const [name, action] of [
  ["empty", ""],
  ["unquoted", "echo ok"],
  ["single apostrophe", "'"],
  ["adjacent apostrophes", "echo ''ok''"],
  ["edge apostrophes", "'echo ok'"],
  ["Unicode", "'café' 日本語 '🙂'"],
  ["dense apostrophes", "'".repeat(2048)],
] as const) {
  test(`trap listing preserves ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    const result = await shell.exec('trap "$action" USR1; trap -p USR1', {
      state: { cwd: "/", variables: { action } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `trap -- '${action.replaceAll("'", "'\\''")}' SIGUSR1\n`);
  });
}

test("trap listing preserves byte-backed actions around apostrophes", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const result = await shell.exec("action=$'\\x27\\xff\\x27\\x27\\xfe\\x27'; trap \"$action\" USR1; trap -p USR1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const encoder = new TextEncoder();
  assert.deepEqual(result.stdoutBytes, Uint8Array.from([
    ...encoder.encode("trap -- ''\\''"), 255,
    ...encoder.encode("'\\'''\\''"), 254,
    ...encoder.encode("'\\''' SIGUSR1\n"),
  ]));
});

test("trap quoting keeps temporary array allocations bounded for dense apostrophes", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const allocations: number[] = [];
  for (const character of ["a", "'"]) {
    let arrays = 0;
    const constructor = context.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        arrays++;
        return Reflect.construct(target, args);
      },
    }));
    const encode = context.mock.method(TextEncoder.prototype, "encode");
    const subarray = context.mock.method(Uint8Array.prototype, "subarray");
    const action = character.repeat(2048);
    let result;
    try {
      result = await shell.exec('trap "$action" USR1; trap -p USR1', {
        state: { cwd: "/", variables: { action } },
      });
      allocations.push(arrays + encode.mock.callCount() + subarray.mock.callCount());
    } finally {
      subarray.mock.restore();
      encode.mock.restore();
      constructor.mock.restore();
    }
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `trap -- '${action.replaceAll("'", "'\\''")}' SIGUSR1\n`);
  }
  assert.ok(allocations[1]! <= allocations[0]! + 16, `plain: ${allocations[0]} arrays, quoted: ${allocations[1]} arrays`);
});
