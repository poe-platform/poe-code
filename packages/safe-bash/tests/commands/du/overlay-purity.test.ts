import { mkdirFusePath, readFuseDirectory, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { shellRun, trace } from "./helpers.js";

const mutators = new Set(["write", "append", "create", "createAnonymous", "mkdir", "unlink", "rmdir",
  "removeRecursive", "removeTree", "rename", "symlink", "link", "setattr", "publish", "publishBatch", "publishSymlink"]);

function observed(filesystem: FuseFileSystem, layer: string, effects: string[]): FuseFileSystem {
  for (const property of mutators) {
    const value: unknown = Reflect.get(filesystem, property);
    if (typeof value !== "function") continue;
    Reflect.set(filesystem, property, (...args: unknown[]) => {
      effects.push(`${layer}.${property}`);
      return Reflect.apply(value, filesystem, args);
    });
  }
  return filesystem;
}

for (const view of ["direct", "readonly", "mount", "nested"] as const) {
  test(`strict DU ${view}: native overlay has zero backend mutations`, async context => {
    const upper = createMemoryFuseFileSystem();
    const effects: string[] = [];
    const overlay = createOverlayFuseFileSystem({ upper: observed(upper, "upper", effects),
      lower: observed(createMemoryFuseFileSystem(), "lower", effects) });
    context.after(() => overlay.destroy());
    await mkdirFusePath(overlay, "/tree");
    const before = await readFuseDirectory(upper, "/");
    assert.deepEqual(before.map(entry => Buffer.from(entry.name).toString()), ["tree"]);
    effects.length = 0;
    let filesystem: FuseFileSystem = overlay;
    if (view === "readonly") filesystem = createReadOnlyFuseFileSystem(overlay);
    if (view === "mount") filesystem = createMountFuseFileSystem([{path:'/',core:overlay,readOnly:false}]);
    if (view === "nested") filesystem = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createReadOnlyFuseFileSystem(overlay) });
    const checked = trace(filesystem); const result = await shellRun(checked.fs, ["-bs", "tree"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "0\ttree\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(checked.calls.map(call => call.method), ["lookup", "lookup", "opendir"]);
    assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => Buffer.from(entry.name).toString()), ["tree"], "native overlay must not leak staging entries");
    assert.deepEqual(effects, [], "no other upper or lower mutation is allowed either");
    assert.deepEqual(await readFuseDirectory(upper, "/"), before);
  });
}
