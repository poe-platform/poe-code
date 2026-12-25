import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createDos2unixCommand, createUnix2dosCommand } from "./index.js";

for (const factory of [createDos2unixCommand, createUnix2dosCommand]) {
  test(`${factory.name} respects the caller's shared memory admission`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const requests: number[] = [];
    const refused = new Error("shared memory refused");
    let reads = 0, writes = 0;
    const command = factory();
    await assert.rejects(async () => command.execute({
      command: command.name, args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (const text of ["abcd", "efgh", "\r\n"]) { reads++; yield Buffer.from(text); }
      } },
      stdout: { async write() { writes++; } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        requests.push(bytes);
        if (bytes > 3) throw refused;
        return () => {};
      } },
    }), error => error === refused);
    assert.deepEqual(requests, [16_384]);
    assert.equal(reads, 0);
    assert.equal(writes, 0);
  });
}
