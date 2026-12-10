import { expect, onTestFinished, test } from "vitest";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/fs/mount";
import { MockS3Client, S3ServiceError, createS3FuseFileSystem, createS3Transport } from "@poe-code/safe-fs/fs/s3";
import type { S3Transport } from "@poe-code/safe-fs";
import { compareFuseInodes } from "@poe-code/safe-fs";
import { readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";


const bytes = (value: string) => new TextEncoder().encode(value);

function own(fs: FuseFileSystem) { onTestFinished(() => fs.destroy()); return fs; }


// Comparisons retain both entries for the full operation; no pathname or
// metadata tuple is accepted as an identity proof.
async function compare(left: FuseFileSystem, leftPath: string, right: FuseFileSystem, rightPath: string) {
  const source = await resolveFusePath(left, leftPath);
  try {
    const target = await resolveFusePath(right, rightPath);
    try { return await compareFuseInodes(left, source.ino, right, target.ino, {}); }
    finally { await target.forget(); }
  } finally { await source.forget(); }
}


test("S3 remapped content does not gain local inode authority from unrelated HEAD metadata", async () => {
  const memory = own(createMemoryFuseFileSystem());
  await writeFuseFile(memory, "/source", bytes("sentinel"));
  const store = new MockS3Client({ buckets: ["bucket"] });
  await store.putObject({ Bucket: "bucket", Key: "source", Body: bytes("sentinel") });
  const effects: string[] = [];
  const transport: S3Transport = {
    ...createS3Transport(store, store.capabilities),
    capabilities: { ...store.capabilities, streamingRead: false, streamingWrite: false },
    // An opaque response carries metadata without the store's private ownership proof.
    headObject: async (input, options) => ({ ...await store.headObject(input, options) }),
    getObject: async () => { effects.push("GET"); return { Body: await readFuseFile(memory, "/source") }; },
    putObject: async () => { effects.push("PUT"); await writeFuseFile(memory, "/source", bytes("damaged")); throw new S3ServiceError("InternalError", 500); },
  };
  const remote = own(createS3FuseFileSystem({ transport, bucket: "bucket" }));
  const mount = own(createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]));
  expect(await compare(mount, "/source", mount, "/remote/source")).toBeUndefined();
  expect(await compare(mount, "/remote/source", mount, "/source")).toBeUndefined();
  const shell = new Shell({ fs: mount });
  const result = await shell.exec("cp /source /remote/source");
  expect(result.exitCode).not.toBe(0);
  expect(effects).toEqual([]);
  expect(await readFuseFile(memory, "/source")).toEqual(bytes("sentinel"));
});
