import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";

const selected = process.env.SAFE_BASH_TEST_OPTIONAL_BUILD;
if (selected !== undefined && selected !== "1") throw new Error("SAFE_BASH_TEST_OPTIONAL_BUILD must be 1 when supplied");

describe("compiled public positioned append capability", { skip: selected === undefined ? "Requires a current public build and SAFE_BASH_TEST_OPTIONAL_BUILD=1" : false }, () => {
  for (const entry of ["poe-code/safe-fs", "poe-code/safe-fs/core"] as const) {
    for (const advertised of [true, false, undefined]) {
      for (const access of ["write", "readwrite"] as const) {
        test(`${entry}: ${access} append requires affirmative positioned support ${String(advertised)}`, async context => {
          const published = entry === "poe-code/safe-fs" ? await import("@poe-code/safe-fs") : await import("@poe-code/safe-fs/core");
          const resource = { writes: [] as { position: bigint | null; bytes: number[] }[], closes: 0 };
          const filesystem = published.createMemoryFuseFileSystem();
          await writeFuseFile(filesystem, "/device", new Uint8Array(7));
          const write = filesystem.write!, append = filesystem.append!, release = filesystem.release;
          filesystem.fileInfo = async () => ({ seekable: true, ...(advertised === undefined ? {} : { appendPosition: advertised }) });
          filesystem.write = async (...args) => {
            resource.writes.push({ position: args[2], bytes: [...args[3]] });
            return write(...args);
          };
          filesystem.append = async (...args) => {
            resource.writes.push({ position: null, bytes: [...args[2]] });
            const receipt = await append(...args);
            return advertised === true ? receipt : { count: receipt.count };
          };
          filesystem.release = async (...args) => { resource.closes++; await release(...args); };
          const descriptor = await openCommandFile({ fs: filesystem, signal: new AbortController().signal, outputBudget: "independent" }, "/device", { access, flag: "a" });
          context.after(() => descriptor.release());
          assert.equal((await descriptor.fileInfo())?.seekable, true);
          assert.equal((await descriptor.fileInfo())?.appendPosition, advertised);
          assert.equal(await descriptor.seekEnd(), 7n);
          assert.equal(await descriptor.write(3n, Uint8Array.of(0, 255)), 2);
          assert.equal(await descriptor.seekEnd(), 7n);
          assert.deepEqual(resource.writes, [{ position: 3n, bytes: [0, 255] }]);
          const receipt = await descriptor.append(Uint8Array.of(97));
          assert.equal(receipt.count, 1);
          assert.equal(receipt.position, advertised === true ? 8n : undefined);
          assert.deepEqual(resource.writes.at(-1), { position: null, bytes: [97] });
          await descriptor.release();
          await descriptor.release();
          assert.equal(resource.closes, 1);
          await assert.rejects(descriptor.write(3n, Uint8Array.of(1)), { code: "EBADF" });
        });
      }
    }

    test(`${entry}: new capability does not silently change memory append semantics`, async context => {
      const published = entry === "poe-code/safe-fs" ? await import("@poe-code/safe-fs") : await import("@poe-code/safe-fs/core");
      const filesystem = published.createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/file", Uint8Array.of(1, 2));
      const descriptor = await openCommandFile({ fs: filesystem, signal: new AbortController().signal, outputBudget: "independent" }, "/file", { access: "write", flag: "a" });
      context.after(() => descriptor.release());
      assert.equal((await descriptor.fileInfo())?.seekable, true);
      assert.equal((await descriptor.fileInfo())?.appendPosition, true);
      await assert.rejects(descriptor.write(-1n, Uint8Array.of(9)), { code: "EINVAL" });
      assert.deepEqual(await readFuseFile(filesystem, "/file"), Uint8Array.of(1, 2));
      assert.deepEqual(await descriptor.append(Uint8Array.of(3)), { count: 1, position: 3n });
      assert.deepEqual(await readFuseFile(filesystem, "/file"), Uint8Array.of(1, 2, 3));
      for (const device of ["null", "zero", "random", "urandom"]) {
        await assert.rejects(statFusePath(filesystem, `/dev/${device}`), { code: "ENOENT" });
      }
    });

    test(`${entry}: capability cannot grant positioned writes to read-only access`, async context => {
      const published = entry === "poe-code/safe-fs" ? await import("@poe-code/safe-fs") : await import("@poe-code/safe-fs/core");
      const filesystem = published.createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/device", new Uint8Array());
      let writes = 0;
      const write = filesystem.write!, append = filesystem.append!;
      filesystem.write = async (...args) => { writes++; return write(...args); };
      filesystem.append = async (...args) => { writes++; return append(...args); };
      const descriptor = await openCommandFile({ fs: filesystem, signal: new AbortController().signal }, "/device", { access: "read", flag: "r" });
      context.after(() => descriptor.release());
      assert.equal((await descriptor.fileInfo())?.seekable, true);
      assert.equal((await descriptor.fileInfo())?.appendPosition, true);
      await assert.rejects(descriptor.append(Uint8Array.of(1)), { code: "EBADF" });
      await assert.rejects(descriptor.write(0n, Uint8Array.of(1)), { code: "EBADF" });
      assert.equal(writes, 0);
    });
  }
});
