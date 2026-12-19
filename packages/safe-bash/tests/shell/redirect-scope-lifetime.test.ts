import assert from "node:assert/strict";
import { test } from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const redirect of ["3>&1", "> /public", ">> /public", "<> /public", "< /public", "> /missing/public", "< /missing/public"]) {
  test(`alternating umasks retire redirect filesystems: ${redirect}`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    const original = Object.getOwnPropertyDescriptor(Runtime.prototype, "getRedirectFs")!;
    const seen = new WeakSet<object>();
    const refs: WeakRef<object>[] = [];
    let active = 0;
    Object.defineProperty(Runtime.prototype, "getRedirectFs", { ...original, value: async function (this: Runtime, ...args: unknown[]) {
      const result = await original.value.apply(this, args);
      const fs = result.fs;
      if (!seen.has(fs)) {
        seen.add(fs);
        refs.push(new WeakRef(fs));
        active++;
        const destroy = fs.destroy;
        fs.destroy = async () => {
          try { await destroy(); }
          finally { active--; }
        };
      }
      return result;
    } });
    context.after(() => Object.defineProperty(Runtime.prototype, "getRedirectFs", original));
    const samples: number[] = [];
    const retained: number[] = [];
    const stdin = { async *[Symbol.asyncIterator]() {
      for (let i = 0; i < 2; i++) {
        await new Promise<void>(resolve => setImmediate(resolve));
        globalThis.gc?.();
        samples.push(active);
        if (globalThis.gc) retained.push(refs.filter(ref => ref.deref()).length);
        yield new TextEncoder().encode("done\n");
      }
    } };
    const privateRedirect = redirect.replace("/public", "/private");
    const seed = redirect === "< /public" ? "umask 022; : >/public; umask 077; : >/private;" : "";
    const result = await shell.exec(`${seed} for n in 8 32; do for ((i=0;i<n;i++)); do umask 022; : ${redirect}; umask 077; : ${privateRedirect}; done; read -r; done`, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    if (redirect.includes("missing")) assert.ok(result.stderr.includes("No such file or directory"));
    else assert.equal(result.stderr, "");
    assert.equal(active, 0, "execution cleanup destroys every redirect filesystem");
    const expected = redirect === "3>&1" ? 0 : 1;
    assert.deepEqual(samples, [expected, expected], "only the current unused filesystem may stay cached");
    if (globalThis.gc) assert.deepEqual(retained, [expected, expected], "retired filesystem objects must be collectible during execution");
    if (expected && !redirect.includes("missing")) {
      assert.equal((await statFusePath(fs, "/public")).mode! & 0o777, 0o644);
      assert.equal((await statFusePath(fs, "/private")).mode! & 0o777, 0o600);
    } else if (!expected) assert.equal(refs.length, 0, "descriptor duplication must not provision filesystems");
  });
}

test("open redirect descriptors survive mask changes until their final alias closes", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`umask 077
exec 3<>/held
exec 4>&3
umask 022
: >/public
say first >&3
exec 3>&-
umask 027
: >>/other
say second >&4
exec 4>&-
pass </held`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first\nsecond\n");
  assert.equal((await statFusePath(fs, "/held")).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(fs, "/public")).mode! & 0o777, 0o644);
  assert.equal((await statFusePath(fs, "/other")).mode! & 0o777, 0o640);
});
