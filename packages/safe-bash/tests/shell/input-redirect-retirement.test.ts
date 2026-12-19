import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { InvocationCleanup } from "../../src/contracts/index.js";
import { InvocationScope } from "../../src/shell/cleanup.js";
import { ShellInput } from "../../src/shell/input.js";
import { setup } from "./helpers.js";

for (const redirect of ['<<< "$payload"', '<<EOF\n$payload\nEOF', '< /data']) {
  test(`completed read inputs retire while execution continues: ${redirect}`, async context => {
    const active = new Set<object>();
    const register = InvocationScope.prototype.register;
    InvocationScope.prototype.register = function(this: InvocationScope, cleanup: InvocationCleanup) {
      const token = {};
      const retire = register.call(this, async () => {
        try { await cleanup(); }
        finally { active.delete(token); }
      });
      active.add(token);
      return () => { retire(); active.delete(token); };
    };
    context.after(() => { InvocationScope.prototype.register = register; });
    const closed = new WeakSet<ShellInput>();
    const inputs: WeakRef<ShellInput>[] = [];
    const close = ShellInput.prototype.close;
    ShellInput.prototype.close = function(this: ShellInput) {
      if (!closed.has(this)) { closed.add(this); inputs.push(new WeakRef(this)); }
      return close.call(this);
    };
    context.after(() => { ShellInput.prototype.close = close; });
    const { shell, fs } = setup({ env: { payload: "v".repeat(65536) } });
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/data", new TextEncoder().encode("value\n"));
    const release = context.mock.method(fs, "release");
    const samples: number[] = [];
    const retained: number[] = [];
    const stdin = { async *[Symbol.asyncIterator]() {
      for (let round = 0; round < 3; round++) {
        await new Promise<void>(resolve => setImmediate(resolve));
        globalThis.gc?.();
        samples.push(active.size);
        if (globalThis.gc) retained.push(inputs.filter(input => input.deref()).length);
        yield new TextEncoder().encode("ok\n");
      }
    } };
    const result = await shell.exec(`for n in 4 12 24; do
      for ((i=0;i<n;i++)); do read -r -n 1 a ${redirect}
      done
      read -r checkpoint; say "$a $checkpoint"
    done`, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "v ok\n".repeat(3));
    assert.equal(result.stderr, "");
    assert.deepEqual(samples, [samples[0], samples[0], samples[0]], "completed inputs must not accumulate fallback callbacks");
    if (globalThis.gc) assert.ok(retained.every(count => count <= 1), `closed inputs still reachable: ${retained}`);
    assert.equal(active.size, 0);
    assert.equal(release.mock.callCount(), redirect === "< /data" ? 40 : 0);
  });
}

for (const redirect of ['<<< payload', '<<EOF\npayload\nEOF', '< /data']) {
  test(`input aliases survive owner release: ${redirect}`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/data", new TextEncoder().encode("payload\n"));
    const release = context.mock.method(fs, "release");
    const result = await shell.exec(`exec 3${redirect}
      exec 4<&3; exec 3<&-
      read -r -n 1 first <&4; read -r rest <&4
      say "$first:$rest"; exec 4<&-`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "p:ayload\n");
    assert.equal(result.stderr, "");
    assert.equal(release.mock.callCount(), redirect === "< /data" ? 1 : 0);
  });

  test(`later redirect failure closes prepared input: ${redirect}`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/data", new TextEncoder().encode("payload\n"));
    const close = context.mock.method(ShellInput.prototype, "close");
    const release = context.mock.method(fs, "release");
    const [first, ...document] = redirect.split("\n");
    const result = await shell.exec(`read -r a ${first} 4</missing\n${document.join("\n")}\nsay after`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "after\n");
    assert.match(result.stderr, /missing: No such file or directory/u);
    assert.equal(close.mock.callCount(), 2, "both prepared input and execution stdin close");
    assert.equal(release.mock.callCount(), redirect === "< /data" ? 1 : 0);
  });

  test(`input close failures survive callback retirement: ${redirect}`, async context => {
    const { shell, fs, commands } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/data", new TextEncoder().encode("payload\n"));
    let input: ShellInput | undefined;
    let closes = 0;
    const close = ShellInput.prototype.close;
    context.mock.method(ShellInput.prototype, "close", async function(this: ShellInput) {
      await close.call(this);
      if (this === input) { closes++; throw null; }
    });
    commands.register({ name: "capture", execute(command) {
      assert.ok(command.stdin instanceof ShellInput);
      input = command.stdin;
      return { exitCode: 0 };
    } });
    await assert.rejects(shell.exec(`capture ${redirect}\nsay after`), error => Object.is(error, null));
    assert.equal(closes, 1);
  });
}
