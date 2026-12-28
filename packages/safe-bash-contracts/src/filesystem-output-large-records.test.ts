import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bindFileOutputBudget, openFileOutput } from "./filesystem-output.js";

const block = 4 * 1024 * 1024;
for (const flag of ["w", "a"] as const) for (const known of [false, true]) for (const short of [false, true]) {
  for (const { name, sizes, allowance } of [
    { name: "small refusal", sizes: [4, 4, 4], allowance: 9 },
    { name: "oversized refusal", sizes: [block + 1], allowance: block },
    { name: "funded oversized record", sizes: [block + 1], allowance: block + 1 },
    { name: "admitted prefix before oversized refusal", sizes: [3, block + 1], allowance: block + 3 },
    { name: "two-block refusal", sizes: [2 * block + 1], allowance: 2 * block },
    { name: "funded two-block record", sizes: [2 * block + 1], allowance: 2 * block + 1 },
    { name: "records crossing physical boundary", sizes: [block - 1, 4], allowance: block + 1 },
    { name: "funded records crossing physical boundary", sizes: [block - 1, 4], allowance: block + 3 },
    { name: "records aligned with physical boundary", sizes: [block, 4], allowance: block + 1 },
    { name: "allowance ending at a record boundary", sizes: [block - 1, 4], allowance: block - 1 },
  ]) {
    test(`record ${flag}: ${name}, known=${known}, short=${short}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const cleanups: (() => void | Promise<void>)[] = [];
      const refused = new Error("quota");
      let charged = 0;
      const prefix = flag === "a" ? Buffer.from("PRE") : new Uint8Array();
      if (prefix.length) await writeFuseFile(fs, "/rows", prefix);
      const context = { fs, signal: new AbortController().signal,
        registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
      bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
        if (bytes.length > allowance - charged) throw refused;
        charged += bytes.length;
        const count = await write();
        charged -= bytes.length - count;
        return count;
      }, known ? () => allowance - charged : undefined);
      const writes: number[] = [];
      const write = fs.write!.bind(fs), append = fs.append!.bind(fs);
      fs.write = async (ino, fh, offset, bytes, options) => {
        assert.ok(bytes.length <= block, "physical writes remain bounded");
        writes.push(bytes.length);
        return write(ino, fh, offset, short ? bytes.subarray(0, 65_537) : bytes, options);
      };
      fs.append = async (ino, fh, bytes, options) => {
        assert.ok(bytes.length <= block, "physical appends remain bounded");
        writes.push(bytes.length);
        return append(ino, fh, short ? bytes.subarray(0, 65_537) : bytes, options);
      };
      const records = sizes.map((size, index) => new Uint8Array(size).fill(index + 1));
      const admitted = [];
      let expected = 0;
      for (const record of records) {
        if (record.length > allowance - expected) break;
        admitted.push(record);
        expected += record.length;
      }
      const output = await openFileOutput(context, "/rows", { flag });
      try {
        if (admitted.length === records.length) {
          await output.writeRecords(records);
          await output.finish();
        } else {
          await assert.rejects(output.writeRecords(records), error => error === refused);
          await assert.rejects(output.finish(), error => error === refused);
          await output.abort(refused);
        }
        const actual = await readFuseFile(fs, "/rows");
        assert.equal(actual.length, prefix.length + expected);
        assert.deepEqual(actual, new Uint8Array(Buffer.concat([prefix, ...admitted])));
        assert.equal(charged, expected);
        if (expected === 0) assert.deepEqual(writes, [], "refused records never reach the filesystem");
      } finally {
        for (const cleanup of cleanups) await cleanup();
        await fs.destroy();
      }
    });
  }
}

for (const flag of ["w", "a"] as const) {
  test(`oversized record ${flag} rejects a receipt larger than the physical write`, async () => {
    const fs = createMemoryFuseFileSystem();
    fs.write = async (_ino, _fh, _offset, bytes) => bytes.length + 1;
    fs.append = async (_ino, _fh, bytes) => ({ count: bytes.length + 1, position: BigInt(bytes.length + 1) });
    const output = await openFileOutput({ fs, signal: new AbortController().signal }, "/rows", { flag });
    try {
      await assert.rejects(output.writeRecords([new Uint8Array(block + 1)]), { code: "EIO" });
    } finally {
      await output.abort(new Error("test cleanup"));
      await fs.destroy();
    }
  });
}
