import assert from "node:assert/strict";
import { Budget, run, makeFsModule } from "@poe-platform/safe-js";
import { FsError as compatibilityError } from "@poe-platform/safe-js/fs";
import { FsError as coreError } from "@poe-platform/safe-js/fs/core";
import { FsError as nodeError } from "@poe-platform/safe-js/fs/node";
import { FsError, createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/core";
import "./safe-packages-retained.mjs";

assert.equal(compatibilityError, FsError);
assert.equal(coreError, FsError);
assert.equal(nodeError, FsError);
const result = await run("return values.map(value => value * 2);", {
  bindings: { values: [2, 3] }, budget: new Budget({ maxSteps: 1000 }),
});
assert.equal(result.ok, true);
assert.deepEqual(result.returnValue, [4, 6]);
const memory = createMemoryFuseFileSystem();
try {
  await writeFuseFile(memory, "/source", Uint8Array.of(42));
  const guest = makeFsModule({ adapter: memory });
  await guest.copyFile("/source", "/copy", 1);
  assert.deepEqual(await readFuseFile(memory, "/copy"), Uint8Array.of(42));
  await assert.rejects(guest.copyFile("/source", "/copy", 1), error => error instanceof FsError && error.code === "EEXIST");
} finally { await memory.destroy(); }
console.log("Standalone SafeJS: guest execution, retained callbacks, and public filesystem identity passed");
