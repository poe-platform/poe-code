import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FuseDescriptorSource } from "@poe-code/safe-fs";

const selected = process.env.SAFE_BASH_TEST_OPTIONAL_BUILD;
if (selected !== undefined && selected !== "1") throw new Error("SAFE_BASH_TEST_OPTIONAL_BUILD must be 1 when supplied");

describe("compiled public native zero-length writes", { skip: selected === undefined ? "Requires a current public build and SAFE_BASH_TEST_OPTIONAL_BUILD=1" : false }, () => {
  for (const entry of ["poe-code/safe-fs", "poe-code/safe-fs/core"] as const) {
    for (const refuseEmpty of [true, false]) {
      for (const access of ["read", "write", "readwrite"] as const) {
        test(`${entry}: ${access} empty writes preserve backend refusal ${refuseEmpty}`, async context => {
          const published = entry === "poe-code/safe-fs" ? await import("@poe-code/safe-fs") : await import("@poe-code/safe-fs/core");
          const resource = { writes: [] as number[], reads: 0, releases: 0 };
          const attr = { type: "character" as const, size: 0n, mode: 0o020666, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n };
          const source: FuseDescriptorSource = {
            identity: {},
            async getattr() { return attr; },
            async access() {},
            async open() { return {
              async getattr() { return attr; },
              async read() { resource.reads++; return new Uint8Array(); },
              async write(_offset, bytes) {
                resource.writes.push(bytes.length);
                if (refuseEmpty && !bytes.length) throw new published.FsError("EPERM");
                return bytes.length ? 1 : 0;
              },
              async release() { resource.releases++; },
            }; },
          };
          const fs = published.createDeviceFuseFileSystem(undefined, { get: fd => fd === 7 ? source : undefined, keys: () => [7] });
          context.after(() => fs.destroy());
          const descriptor = await published.openFuseFile(fs, "/fd/7", { flag: "r", access });
          const empty = new Uint8Array();
          if (access === "read") {
            await assert.rejects(fs.write!(descriptor.ino, descriptor.fh, 0n, empty), { code: "EBADF" });
            assert.deepEqual(resource.writes, []);
          } else {
            for (const bytes of [empty, Uint8Array.of(255, 254)]) {
              const writing = fs.write!(descriptor.ino, descriptor.fh, 0n, bytes);
              if (refuseEmpty && !bytes.length) await assert.rejects(writing, { code: "EPERM" });
              else assert.equal(await writing, bytes.length ? 1 : 0);
            }
            assert.deepEqual(resource.writes, [0, 2]);
          }
          if (access !== "write") {
            assert.deepEqual(await fs.read(descriptor.ino, descriptor.fh, 0n, 0), empty);
            assert.equal(resource.reads, 1);
          } else {
            await assert.rejects(fs.read(descriptor.ino, descriptor.fh, 0n, 0), { code: "EBADF" });
            assert.equal(resource.reads, 0);
          }
          await descriptor.release();
          await descriptor.release();
          assert.equal(resource.releases, 1);
          await assert.rejects(fs.write!(descriptor.ino, descriptor.fh, 0n, empty), { code: "EBADF" });
          await assert.rejects(fs.read(descriptor.ino, descriptor.fh, 0n, 0), { code: "EBADF" });
          assert.deepEqual(resource.writes, access === "read" ? [] : [0, 2]);
          assert.equal(resource.reads, access === "write" ? 0 : 1);
        });
      }
    }
  }
});
