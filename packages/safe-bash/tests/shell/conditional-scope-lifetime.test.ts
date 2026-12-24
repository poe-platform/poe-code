import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const getpath of [false, true]) for (const body of ["[[ x == x ]]", "[[ -d / ]]", "[[ -d /missing ]]"]) {
  test(`function conditional retires filesystem scopes: ${body}, cwd tracking=${getpath}`, async context => {
    const backing = createMemoryFuseFileSystem();
    if (!getpath) delete backing.getpath;
    const { shell } = setup({ fs: backing });
    context.after(() => shell.dispose());
    const descriptor = Object.getOwnPropertyDescriptor(Runtime.prototype, "fs")!;
    const seen = new WeakSet<object>();
    const refs: WeakRef<object>[] = [];
    let created = 0;
    let active = 0;
    Object.defineProperty(Runtime.prototype, "fs", { ...descriptor, get(this: Runtime) {
      const fs = descriptor.get!.call(this);
      if (!seen.has(fs)) {
        seen.add(fs);
        refs.push(new WeakRef(fs));
        created++;
        active++;
        const destroy = fs.destroy;
        fs.destroy = async () => {
          try { await destroy(); }
          finally { active--; }
        };
      }
      return fs;
    } });
    context.after(() => Object.defineProperty(Runtime.prototype, "fs", descriptor));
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
    const result = await shell.exec(`declare -a keep; f(){ ${body}; }; for n in 8 32; do for ((i=0;i<n;i++)); do f "$i"; done; set -- fresh; read -r; done`, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(samples, [0, 0], "returned functions must release their filesystem scopes before exec ends");
    if (globalThis.gc) assert.deepEqual(retained, [0, 0], "cleanup must not retain retired filesystem objects");
    if (body === "[[ x == x ]]") assert.equal(created, 0, "string predicates must not create a filesystem scope");
    else assert.ok(created > 0, "filesystem predicate exercised scoped access");
  });
}

test("function descriptors survive conditional scope retirement until their last alias closes", async context => {
  const backing = createMemoryFuseFileSystem();
  let releases = 0;
  delete backing.getpath;
  const { shell } = setup({ fs: { ...backing, async release(...args) {
    await backing.release(...args);
    releases++;
  } } });
  context.after(() => shell.dispose());
  const samples: number[] = [];
  const stdin = { async *[Symbol.asyncIterator]() {
    for (let i = 0; i < 3; i++) {
      samples.push(releases);
      yield new TextEncoder().encode("done\n");
    }
  } };
  const result = await shell.exec(`declare -a keep
f(){ [[ -d / ]]; exec 3<>/file; say first >&3; exec 4>&3; }
f
read -r
exec 3>&-
read -r
say second >&4
[[ -f /file ]]
status=$?
exec 4>&-
read -r
pass </file
exit "$status"`, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first\nsecond\n");
  assert.deepEqual(samples, [0, 0, 1], "only the last descriptor alias releases the handle");
});
