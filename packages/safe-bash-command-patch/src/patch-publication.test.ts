import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { PatchPublication } from "./patch-publication.js";

for (const advertised of [false, undefined]) for (const operation of ["write", "mkdir"] as const) {
  test(`patch refuses ${operation} without affirmative publication authority: ${advertised}`, async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const getattr = fs.getattr.bind(fs);
    fs.getattr = async (...args) => {
      const attr = { ...await getattr(...args) };
      if (advertised === undefined) delete attr.atomicPublication;
      else attr.atomicPublication = advertised;
      return attr;
    };
    let mutations = 0, chunks = 0;
    fs.publish = async () => { mutations++; assert.fail("unadmitted publication"); };
    fs.mkdir = async () => { mutations++; assert.fail("unadmitted directory creation"); };
    const publication = new PatchPublication({ command: "patch", args: [], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
      signal: new AbortController().signal });
    try {
      await assert.rejects(operation === "mkdir" ? publication.mkdir("/directory") : publication.write("/file", {
        async *[Symbol.asyncIterator]() { chunks++; yield Uint8Array.of(1); }
      }, undefined), /filesystem does not support conditional patch publication/u);
      assert.equal(mutations, 0);
      assert.equal(chunks, 0);
      assert.deepEqual(await readFuseDirectory(memory, "/"), []);
    } finally { await publication.close(); }
  });
}
