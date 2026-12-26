import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";
import { stateMonitor } from "../../src/shell/arrays/state.js";
import { Runtime } from "../../src/shell/runtime.js";

for (const body of [":", "shift; return 7", 'set -u; : "$missing"']) {
  test(`source restores the original caller array after ${body}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const session = shell.createSession();
    t.after(() => session.dispose());
    await writeFuseFile(fs, "/inner", new TextEncoder().encode(body));
    await writeFuseFile(fs, "/outer", new TextEncoder().encode('source /inner inner tail; say "$?:$#:$1:$2"'));
    const restorations: boolean[] = [];
    const source = Runtime.prototype.sourceBuiltin;
    t.mock.method(Runtime.prototype, "sourceBuiltin", async function (this: Runtime, ...args: Parameters<Runtime["sourceBuiltin"]>) {
      const raw = stateMonitor(args[1])!.raw;
      const positional = raw.positional;
      const offset = raw.positionalOffset ?? 0;
      try { return await source.apply(this, args); }
      finally { restorations.push(raw.positional === positional && (raw.positionalOffset ?? 0) === offset); }
    });
    const setupResult = await session.exec("set -- skip caller{1..64}; shift");
    assert.equal(setupResult.exitCode, 0, setupResult.stderr);
    for (let turn = 0; turn < 3; turn++) {
      const result = await session.exec('for i in {1..4}; do source /outer outer "two words"; done');
      if (body.includes("missing")) {
        assert.equal(result.exitCode, 127);
        assert.ok(result.stderr.includes("missing: unbound variable"), result.stderr);
        assert.equal(result.stdout, "");
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, `${body === ":" ? 0 : 7}:2:outer:two words\n`.repeat(4));
      }
      const caller = await session.exec('say "$#:$1:${64}"');
      assert.equal(caller.exitCode, 0, caller.stderr);
      assert.equal(caller.stdout, "64:caller1:caller64\n");
      assert.equal(caller.stderr, "");
    }
    assert.equal(restorations.length, body.includes("missing") ? 6 : 24);
    assert.ok(restorations.every(Boolean), "each source must restore the exact caller array and offset without adding a proxy");
  });
}

test("source retains top-level set arguments but restores function arguments", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/replace", new TextEncoder().encode('set -- changed "two words"; return 7'));
  const result = await shell.exec(`
set -- caller
source /replace temporary
say "$?:$#:$1:$2"
f() { source /replace temporary; say "$?:$#:$1"; }
f function
say "$#:$1:$2"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "7:2:changed:two words\n7:1:function\n2:changed:two words\n");
});
