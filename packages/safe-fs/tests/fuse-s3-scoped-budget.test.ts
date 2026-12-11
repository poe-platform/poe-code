import { expect, it } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";

const name = new TextEncoder().encode("dir");

it.each(["none", "inner", "outer"] as const)("charges nested native S3 scopes per request with the %s limit", async limited => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "dir/file", Body: new Uint8Array([1]) });
  const backing = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  let innerCharges = 0, outerCharges = 0;
  const failure = new Error("transport budget"), signal = new AbortController().signal;
  const inner = scopeFuseFileSystem(backing, () => { if (++innerCharges > 2 && limited === "inner") throw failure; }, signal);
  const readonly = createReadOnlyFuseFileSystem(inner);
  const outer = scopeFuseFileSystem(readonly, () => { if (++outerCharges > 2 && limited === "outer") throw failure; }, signal);
  const start = client.requests.length;
  try {
    if (limited === "none") {
      const entry = await outer.lookup(outer.root, name);
      await outer.forget(entry.ino, 1);
      expect(client.requests.length - start).toBe(3);
      expect(innerCharges).toBe(3);
      expect(outerCharges).toBe(3);
    } else {
      await expect(outer.lookup(outer.root, name)).rejects.toBe(failure);
      expect(client.requests.length - start).toBe(2);
    }
  } finally { await outer.destroy(); await readonly.destroy(); await inner.destroy(); await backing.destroy(); }
});

it("isolates transport budgets while another scope is paused", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const head = client.headObject.bind(client);
  let entered!: () => void, resume!: () => void;
  const paused = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { resume = resolve; });
  client.headObject = async (input, options) => {
    if (input.Key === "left") { entered(); await wait; }
    return head(input, options);
  };
  const backing = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  let leftCharges = 0, rightCharges = 0;
  const failure = new Error("left transport budget"), signal = new AbortController().signal;
  const left = scopeFuseFileSystem(backing, () => { if (++leftCharges > 1) throw failure; }, signal);
  const right = scopeFuseFileSystem(backing, () => { rightCharges++; }, signal);
  const pending = expect(left.lookup(left.root, new TextEncoder().encode("left"))).rejects.toBe(failure);
  await paused;
  try {
    await expect(right.lookup(right.root, name)).rejects.toMatchObject({ code: "ENOENT" });
    expect(rightCharges).toBe(3);
    expect(leftCharges).toBe(1);
  } finally {
    resume(); await pending;
    await left.destroy(); await right.destroy(); await backing.destroy();
  }
});

it("keeps read-only handle acquisition available and charges paginated directory requests", async () => {
  const client = new MockS3Client({ buckets: ["bucket"], pageSize: 1 });
  for (const key of ["dir/a", "dir/b", "dir/c"]) await client.putObject({ Bucket: "bucket", Key: key, Body: new Uint8Array([1]) });
  const backing = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  const readonly = createReadOnlyFuseFileSystem(backing);
  let charges = 0;
  const scoped = scopeFuseFileSystem(readonly, () => { charges++; }, new AbortController().signal);
  try {
    const dir = await scoped.lookup(scoped.root, name);
    const file = await scoped.lookup(dir.ino, new TextEncoder().encode("a"));
    const fh = await scoped.open(file.ino, { access: "read" });
    expect(await scoped.read(file.ino, fh, 0n, 1)).toEqual(new Uint8Array([1]));
    await scoped.release(file.ino, fh);
    const start = charges, before = client.requests.length;
    const dh = await scoped.opendir(dir.ino);
    expect(client.requests.length - before).toBe(0);
    expect(charges - start).toBe(1);
    const readStart = charges;
    let offset = 0n;
    const names = [];
    for (;;) {
      const page = await scoped.readdir(dir.ino, dh, offset, 1);
      names.push(...page.entries.map(entry => new TextDecoder().decode(entry.name)));
      if (page.eof) break;
      offset = page.entries.at(-1)!.nextOffset;
    }
    expect(names).toEqual(['a', 'b', 'c']);
    // Three pages and two boundary probes; the final page needs no probe.
    expect(client.requests.length - before).toBe(5);
    expect(charges - readStart).toBe(5);
    await scoped.releasedir(dir.ino, dh);
  } finally { await scoped.destroy(); await readonly.destroy(); await backing.destroy(); }
});

it.each([false, true])("preserves quota open's request context during provider revalidation, limited=%s", async limited => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "file", Body: new Uint8Array([1]) });
  const backing = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  const open = backing.open, fileName = new TextEncoder().encode("file");
  // Revalidation checks HEAD and the sibling prefix before acquiring the response body.
  backing.open = async (ino, options) => {
    const checked = await backing.lookup(backing.root, fileName, options);
    await backing.forget(checked.ino, 1);
    return open(ino, options);
  };
  const quota = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
  let charges = 0;
  const failure = new Error("acquisition request limit");
  const scoped = scopeFuseFileSystem(quota, () => { if (++charges > 2 && limited) throw failure; }, new AbortController().signal);
  try {
    const file = await scoped.lookup(scoped.root, fileName);
    charges = 0;
    const before = client.requests.length;
    if (limited) {
      await expect(scoped.open(file.ino)).rejects.toBe(failure);
      expect(client.requests.length - before).toBe(2);
    } else {
      const fh = await scoped.open(file.ino);
      expect(client.requests.length - before).toBe(3);
      expect(charges).toBe(3);
      await scoped.release(file.ino, fh);
    }
  } finally { await scoped.destroy(); await quota.destroy(); await backing.destroy(); }
});
