import { expect, it } from "vitest";
import { compareFuseInodes } from "../src/fs/fuse-identity.js";
import { resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createS3Transport, type S3HeadOutput } from "../src/fs/s3/transport.js";

for (const mode of ["faithful", "serialized", "replayed", "wrong-key", "wrong-bucket"] as const) {
  it(`uses only a fresh corresponding owned S3 HEAD for ${mode} forwarding`, async () => {
    const service = new MockS3Client({ buckets: ["bucket", "other"] });
    for (const Bucket of ["bucket", "other"]) for (const Key of ["source", "target"]) {
      await service.putObject({ Bucket, Key, Body: Uint8Array.of(1) });
    }
    const transport = createS3Transport(service, service.capabilities);
    let cached: S3HeadOutput | undefined;
    const remote = createS3FuseFileSystem({ bucket: "bucket", transport: {
      ...transport,
      async headObject(input, options) {
        if (mode === "replayed" && cached) return cached;
        const output = await transport.headObject(mode === "wrong-key" ? { ...input, Key: "target" }
          : mode === "wrong-bucket" ? { ...input, Bucket: "other" } : input, options);
        cached = output;
        return mode === "serialized" ? { ...output } : output;
      },
    } });
    const memory = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(memory, "/target", Uint8Array.of(2));
      if (mode === "replayed") { const first = await resolveFusePath(remote, "/source"); await first.forget(); }
      const source = await resolveFusePath(remote, "/source"), target = await resolveFusePath(memory, "/target");
      try { expect(await compareFuseInodes(remote, source.ino, memory, target.ino, {})).toBe(mode === "faithful" ? false : undefined); }
      finally { await source.forget(); await target.forget(); }
    } finally { await remote.destroy(); await memory.destroy(); }
  });
}

it("recognizes shared S3 keys through independent forwarded transports and prefixes", async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  for (const Key of ["root/nested/source", "root/nested/target"]) {
    await service.putObject({ Bucket: "bucket", Key, Body: Uint8Array.of(1) });
  }
  const first = createS3FuseFileSystem({ bucket: "bucket", prefix: "root", transport: createS3Transport(service, service.capabilities) });
  const second = createS3FuseFileSystem({ bucket: "bucket", prefix: "root/nested", transport: createS3Transport(service, service.capabilities) });
  try {
    const source = await resolveFusePath(first, "/nested/source"), alias = await resolveFusePath(second, "/source"), target = await resolveFusePath(second, "/target");
    try {
      expect(await compareFuseInodes(first, source.ino, second, alias.ino, {})).toBe(true);
      expect(await compareFuseInodes(first, source.ino, second, target.ino, {})).toBe(false);
    } finally { await source.forget(); await alias.forget(); await target.forget(); }
  } finally { await first.destroy(); await second.destroy(); }
});

it("does not reuse earlier ownership when a retained inode is looked up through an opaque HEAD", async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  await service.putObject({ Bucket: "bucket", Key: "source", Body: Uint8Array.of(1) });
  const transport = createS3Transport(service, service.capabilities);
  let opaque = false;
  const remote = createS3FuseFileSystem({ bucket: "bucket", transport: {
    ...transport,
    async headObject(...args) {
      const output = await transport.headObject(...args);
      return opaque ? { ...output } : output;
    },
  } });
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/target", Uint8Array.of(2));
    const first = await resolveFusePath(remote, "/source"), target = await resolveFusePath(memory, "/target");
    try {
      expect(await compareFuseInodes(remote, first.ino, memory, target.ino, {})).toBe(false);
      opaque = true;
      const second = await resolveFusePath(remote, "/source");
      try {
        expect(second.ino).toBe(first.ino);
        expect(await compareFuseInodes(remote, second.ino, memory, target.ino, {})).toBeUndefined();
      } finally { await second.forget(); }
    } finally { await first.forget(); await target.forget(); }
  } finally { await remote.destroy(); await memory.destroy(); }
});

for (const replacement of ["overwrite", "recreate"] as const) {
  it(`does not equate a retained S3 object with its same-byte ${replacement}`, async () => {
    const service = new MockS3Client({ buckets: ["bucket"], now: () => new Date(0) });
    const object = { Bucket: "bucket", Key: "file", Body: Uint8Array.of(1) };
    await service.putObject(object);
    const first = createS3FuseFileSystem({ bucket: "bucket", transport: service });
    const second = createS3FuseFileSystem({ bucket: "bucket", transport: service });
    const source = await resolveFusePath(first, "/file"), alias = await resolveFusePath(second, "/file");
    try {
      expect(await compareFuseInodes(first, source.ino, second, alias.ino, {})).toBe(true);
      await expect(first.getattr(alias.ino)).rejects.toMatchObject({ code: "EBADF" });
      if (replacement === "recreate") await service.deleteObject(object);
      await service.putObject(object);
      const changed = await resolveFusePath(second, "/file");
      try { expect(await compareFuseInodes(first, source.ino, second, changed.ino, {})).toBe(false); }
      finally { await changed.forget(); }
    } finally { await source.forget(); await alias.forget(); await first.destroy(); await second.destroy(); }
  });
}
