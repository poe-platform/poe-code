import assert from "node:assert/strict";
import { FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/core";
import "./safe-packages-realms.mjs";
import "./safe-packages-retained.mjs";
import "./safe-packages-date.mjs";
import "./safe-packages-object.mjs";
import "./safe-packages-indexed.mjs";
import "./safe-packages-named.mjs";
import "./safe-packages-named-mutations.mjs";
import "./safe-packages-console-override.mjs";
import "./safe-packages-callback-phases.mjs";
import { Budget, run, admitNativePromiseProperties, makeFsModule } from "@poe-platform/safe-js";
import { admitNativePromiseProperties as admitCoreProperties } from "@poe-platform/safe-js/core";
import { FsError as CompatibilityFsError } from "@poe-platform/safe-js/fs";
import { FsError as CoreFsError } from "@poe-platform/safe-js/fs/core";
import { FsError as NodeFsError } from "@poe-platform/safe-js/fs/node";

assert.equal(FsError, CompatibilityFsError);
assert.equal(FsError, CoreFsError);
assert.equal(FsError, NodeFsError);
assert.equal(admitNativePromiseProperties, admitCoreProperties);
const promiseKey = Symbol("kResourceStore");
const importedPromise = Promise.resolve(promiseKey);
Object.defineProperty(importedPromise, promiseKey, { value: promiseKey });
admitNativePromiseProperties(importedPromise, [promiseKey]);
const promiseResult = await run("const keys = Object.getOwnPropertySymbols(input); return [keys.length, input[keys[0]] === keys[0], await input === keys[0]]", { bindings: { input: importedPromise } });
assert.equal(promiseResult.ok, true);
assert.deepEqual(promiseResult.returnValue, [1, true, true]);
const result = await run("return values.map(value => value * 2);", {
  bindings: { values: [2, 3] }, budget: new Budget({ maxSteps: 1000 }),
});
assert.equal(result.ok, true);
assert.deepEqual(result.returnValue, [4, 6]);
for (const entry of ["@poe-platform/safe-js", "@poe-platform/safe-js/core"]) {
  const { Budget: EntryBudget, run: execute } = await import(entry);
  const functionResult = await execute(`
    function Counter(value) { this.value = value; }
    Counter.label = "counter";
    Counter.fn = Counter.prototype = { read: function () { return this.value; } };
    function Child(value) { Counter.call(this, value); }
    Child.prototype = Object.create(Counter.prototype, {
      constructor: { value: Child, writable: true, configurable: true }
    });
    const child = new Child(7);
    const Bound = Child.bind(null, 9);
    const arrow = () => 1;
    arrow.label = "arrow";
    let denied = false;
    try { new arrow(); } catch (error) { denied = true; }
    return [Counter.label, child.read(), child instanceof Child,
      child instanceof Counter, Counter.fn === Counter.prototype,
      child.constructor === Child, new Bound().read(), arrow.label,
      denied, Counter.constructor === Function, Array.constructor === Function, Object.keys(Child.prototype).length];
  `, { budget: new EntryBudget({ maxSteps: 10_000, dataSize: 100_000 }) });
  assert.equal(functionResult.ok, true, entry);
  assert.deepEqual(functionResult.returnValue, ["counter", 7, true, true, true, true, 9, "arrow", true, true, true, 0], entry);
}
const source = createMemoryFuseFileSystem();
const target = createMemoryFuseFileSystem();
await writeFuseFile(source, "/input", new Uint8Array([42]));
const publish = target.publish.bind(target);
let publications = 0;
target.publish = async (parent, name, contents, options) => {
  assert.equal(options.expected, null);
  publications++;
  return publish(parent, name, contents, options);
};
const mountRoot = createMemoryFuseFileSystem();
const mounted = createMountFuseFileSystem([{path: '/', core: mountRoot, readOnly: false}, {path: "/source", core: source, readOnly: false}, {path: "/target", core: target, readOnly: false}]);
try {
  const guestFs = makeFsModule({ adapter: mounted });
  await guestFs.copyFile("/source/input", "/target/copy", 1);
  assert.equal(publications, 1);
  await assert.rejects(guestFs.copyFile("/source/input", "/target/copy", 1), error => error instanceof FsError && error.code === "EEXIST");
  assert.equal(publications, 1);
  assert.deepEqual(await readFuseFile(target, "/copy"), new Uint8Array([42]));
} finally { await mounted.destroy(); await mountRoot.destroy(); await source.destroy(); await target.destroy(); }
console.log("Standalone SafeJS: guest execution, callbacks, and public filesystem identity passed");
