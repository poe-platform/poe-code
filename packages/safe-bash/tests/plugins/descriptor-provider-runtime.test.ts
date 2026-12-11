import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import assert from "node:assert/strict";
import { describe, test } from "node:test";

const selected = process.env.SAFE_BASH_TEST_OPTIONAL_BUILD;
if (selected !== undefined && selected !== "1") throw new Error("SAFE_BASH_TEST_OPTIONAL_BUILD must be 1 when supplied");

describe("compiled public descriptor provider API", { skip: selected === undefined ? "Requires a current public build and SAFE_BASH_TEST_OPTIONAL_BUILD=1" : false }, () => {
  for (const name of ["poe-code/safe-fs", "poe-code/safe-fs/core"] as const) {
    test(`${name} exposes managed observation without granting read access`, async () => {
      const published = name === "poe-code/safe-fs" ? await import("@poe-code/safe-fs") : await import("@poe-code/safe-fs/core");
      assert.equal(typeof published.createMemoryFuseFileSystem, "function");
      const resource = { closes: 0, writes: 0 };
      const fs = published.createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/device", new Uint8Array());
      const release = fs.release, write = fs.write!;
      fs.probeRead = async (_ino, handle) => { assert.equal(handle, retained); return "ready"; };
      fs.read = async () => { assert.fail("Observation must not consume input"); };
      fs.write = async (...args) => { resource.writes++; return write(...args); };
      fs.release = async (...args) => { resource.closes++; await release(...args); };
      const open = fs.open;
      let retained: Awaited<ReturnType<typeof open>>;
      fs.open = async (...args) => { retained = await open(...args); return retained; };
      delete fs.setattr;
      const descriptor = await openCommandFile({ fs, signal: new AbortController().signal, outputBudget: "independent" }, "/device", { access: "write", flag: "r" });
      try {
        assert.equal(await descriptor.probeRead!(), "ready");
        assert.equal(resource.writes, 0);
        await assert.rejects(descriptor.read(0n, 1), error => error instanceof published.FsError && error.code === "EBADF");
        await assert.rejects(descriptor.setattr({ size: 0n }), error => error instanceof published.FsError && error.code === "ENOTSUP");
        assert.equal(await descriptor.write(0n, Uint8Array.of(0, 255)), 2);
        assert.equal(resource.writes, 1);
      } finally { await descriptor.release(); }
      await descriptor.release();
      assert.equal(resource.closes, 1);
      await assert.rejects(descriptor.probeRead!(), error => error instanceof published.FsError && error.code === "EBADF");
    });

    test(`${name} does not install devices in a fresh filesystem`, async () => {
      const published = name === "poe-code/safe-fs" ? await import("@poe-code/safe-fs") : await import("@poe-code/safe-fs/core");
      const filesystem = published.createMemoryFuseFileSystem();
      for (const device of ["null", "zero", "random", "urandom"]) {
        await assert.rejects(statFusePath(filesystem, `/dev/${device}`), error => error instanceof published.FsError && error.code === "ENOENT");
      }
    });
  }
});
