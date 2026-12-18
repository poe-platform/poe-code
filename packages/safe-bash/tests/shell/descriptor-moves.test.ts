import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("moves close their source and reject closed descriptors", async () => {
  for (const source of [": 3>out 4>&3- 5>&3", ": 3<input 4<&3- 5<&3", ": 4>&3-"]) {
    const { shell, fs } = setup();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("one\n"));
    const actual = await shell.exec(source);
    assert.equal(actual.exitCode, 1, source);
    assert.match(actual.stderr, /Bad file descriptor/u, source);
  }
});

test("expanded moves reject before running their body and preserve source", async () => {
  const { shell, fs } = setup();
  const result = await shell.exec('target=3-; { say outer >&3; { say inner >&4; } 4>&$target; say restored >&3; } 3>out');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stderr, /3-: ambiguous redirect/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "outer\nrestored\n");
});

test("moved input closes only the source slot, not duplicate offsets", async () => {
  const { shell, fs } = setup();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("one\ntwo\n"));
  const result = await shell.exec('{ : 5<&3; { read -r first <&4; say "$first"; } 4<&3-; : 6<&3; pass <&5; } 3<input 5<input');
  assert.equal(result.stdout, "one\none\ntwo\n");
  assert.match(result.stderr, /3: Bad file descriptor/u);
});

test("moving standard input closes the parent slot and updates origin", async () => {
  const { shell, commands } = setup();
  commands.register({ name: "origin", execute(context) { assert.equal(context.stdinIsDefault, false); return { exitCode: 0 }; } });
  const result = await shell.exec(': 4<&0-; origin; : 5<&0');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /0: Bad file descriptor/u);
});

test("moved stdin preserves provenance and cancellation", async () => {
  const { shell, commands } = setup();
  commands.register({ name: "origin", execute(context) { assert.equal(context.stdinIsDefault, false); return { exitCode: 0 }; } });
  assert.equal((await shell.exec("origin 3<&0 0<&3-", { stdin: "" })).exitCode, 0);
  const controller = new AbortController();
  const reason = new Error("stop moved input");
  const stdin = { [Symbol.asyncIterator]() { return { next: () => new Promise<IteratorResult<Uint8Array>>(() => {}), return: async () => ({ done: true as const, value: undefined }) }; } };
  const pending = shell.exec("read value 3<&0 0<&3-", { stdin, signal: controller.signal });
  setTimeout(() => controller.abort(reason), 20);
  await assert.rejects(pending, (error) => error === reason);
});

test("temporary output moves onto occupied descriptors restore both channels", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('exec 3>orig 4>audit; : 3>&4-; say original >&3; say row >&4; say "$? [$(<orig)] [$(<audit)]"');
  assert.equal(result.stdout, "0 [original] [row]\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("temporary input moves onto occupied descriptors restore both cursors", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/orig", new TextEncoder().encode("original\n"));
  await writeFuseFile(fs, "/input", new TextEncoder().encode("first\nsecond\n"));
  const result = await shell.exec('exec 3<orig 4<input; read -r -u3 first 3<&4-; read -r -u3 original; read -r -u4 second; say "$? [$first] [$original] [$second]"');
  assert.equal(result.stdout, "0 [first] [original] [second]\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const [name, source, expected] of [
  ["free destination", 'exec 4>audit; : 3>&4-; say row >&4; say "$? [$(<audit)]"', "1 []\n"],
  ["persistent move", 'exec 3>orig 4>audit; exec 3>&4-; say moved >&3; say row >&4; say "$? [$(<orig)] [$(<audit)]"', "1 [] [moved]\n"],
] as const) {
  test(`numeric output moves keep the source closed with a ${name}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, expected);
    assert.ok(result.stderr.includes("4: Bad file descriptor"), result.stderr);
    assert.equal(result.exitCode, 0);
  });
}
