import { removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import assert from "node:assert/strict";
import { describe, test } from "node:test";

const selected = process.env.SAFE_BASH_TEST_OPTIONAL_BUILD;
if (selected !== undefined && selected !== "1") throw new Error("SAFE_BASH_TEST_OPTIONAL_BUILD must be 1 when supplied");

describe("public retained descriptor positions", { skip: selected === undefined ? "Requires a current public build and SAFE_BASH_TEST_OPTIONAL_BUILD=1" : false }, () => {
  test("public append cursor survives unrelated growth, truncation and unlink", async () => {
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Buffer.from("abc"));
    const descriptor = await openCommandFile({ fs, signal: new AbortController().signal, outputBudget: "independent" }, "/file", { access: "readwrite", flag: "a" });
    try {
      assert.equal((await descriptor.fileInfo())?.seekable, true);
      assert.ok(descriptor.seekEnd);
      assert.equal(await descriptor.seekEnd(), 3n);
      const appended = await descriptor.append(Buffer.from("X"));
      assert.equal(appended.count, 1);
      assert.equal(appended.position, 4n);
      await writeFuseFile(fs, "/file", Buffer.from("YY"), {flag:'a'});
      assert.equal((await descriptor.getattr()).size, 6n);
      await descriptor.read(0n, 1);
      await descriptor.setattr({ size: 2n });
      await removeFusePath(fs, "/file");
      assert.equal((await descriptor.getattr()).size, 2n);
    } finally { await descriptor.release(); }
    await assert.rejects(descriptor.seekEnd(), { code: "EBADF" });
  });

  test("public mounted readonly descriptors preserve query support without mutation authority", async () => {
    const { createMemoryFuseFileSystem, createMountFuseFileSystem, createReadOnlyFuseFileSystem } = await import("@poe-code/safe-fs");
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input", Buffer.from("abc"));
    const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/readonly",core:createReadOnlyFuseFileSystem(backing),readOnly:false}]);
    const descriptor = await openCommandFile({ fs, signal: new AbortController().signal }, "/readonly/input", { access: "read", flag: "r" });
    try {
      assert.equal((await descriptor.fileInfo())?.seekable, true);
      assert.ok(descriptor.seekEnd);
      assert.deepEqual(await descriptor.read(0n, 2), Uint8Array.of(97, 98));
      assert.equal(await descriptor.seekEnd(), 3n);
      await assert.rejects(descriptor.write(0n, Uint8Array.of(90)), { code: "EBADF" });
      assert.equal(await descriptor.seekEnd(), 3n);
      const controller = new AbortController();
      controller.abort(false);
      await assert.rejects(descriptor.seekEnd({ signal: controller.signal }), reason => reason === false);
      assert.equal(await descriptor.seekEnd(), 3n);
    } finally { await descriptor.release(); }
  });
});
