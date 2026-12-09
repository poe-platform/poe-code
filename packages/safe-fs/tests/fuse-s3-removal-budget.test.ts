import { expect, it } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import type { FuseRemovalContext } from "../src/contracts/fuse.js";
import { removeFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { statFusePath } from "../src/fs/fuse-runtime.js";

async function fixture(count: number, pageSize = 1) {
  const client = new MockS3Client({ buckets: ["bucket"], pageSize });
  for (let index = 0; index < count; index++) await client.putObject({ Bucket: "bucket", Key: `dir/${index}`, Body: new Uint8Array([1]) });
  return client;
}

it.each([{ maxRequests: 8 }, { maxDeleteObjects: 2 }, { maxListEntries: 4 }])("reserves the complete recursive deletion before mutation with %j", async removalLimits => {
  const client = await fixture(4);
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", removalLimits });
  const start = client.requests.length;
  try {
    await expect(removeFusePath(fs, "/dir", { recursive: true })).rejects.toMatchObject({ code: "EFBIG" });
    const requests = client.requests.slice(start);
    expect(requests.some(request => request.operation === "deleteObject")).toBe(false);
    expect(requests.length).toBeLessThanOrEqual(removalLimits.maxRequests ?? Infinity);
  } finally { await fs.destroy(); }
});

it.each(["raw", "scope", "mount", "devices", "quota"] as const)("removes implicit directories through %s with bounded aggregate policy", async wrapper => {
  const client = await fixture(40, 3);
  const backing = createS3FuseFileSystem({ transport: client, bucket: "bucket", removalLimits: { maxRequests: 100, maxListEntries: 100, maxDeleteObjects: 40 } });
  const fs = wrapper === "raw" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
    : wrapper === "devices" ? createDeviceFuseFileSystem(backing) : createQuotaFuseFileSystem(backing, { maxBytes: 100 });
  const start = client.requests.length;
  try {
    await removeFusePath(fs, "/dir", { recursive: true });
    const requests = client.requests.slice(start);
    expect(requests.filter(request => request.operation === "deleteObject")).toHaveLength(40);
    expect(requests.length).toBeLessThanOrEqual(100);
    await expect(statFusePath(fs, "/dir")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); await backing.destroy(); }
});

it("counts ancestor inspection and keeps concurrent removals independent", async () => {
  const client = await fixture(2, 1000);
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", removalLimits: { maxRequests: 6 } });
  try {
    await Promise.all([removeFusePath(fs, "/dir/0"), removeFusePath(fs, "/dir/1")]);
    expect(client.requests.filter(request => request.operation === "deleteObject")).toHaveLength(2);
  } finally { await fs.destroy(); }
  await client.putObject({ Bucket: "bucket", Key: "dir/0", Body: new Uint8Array([1]) });
  const capped = createS3FuseFileSystem({ transport: client, bucket: "bucket", removalLimits: { maxRequests: 5 } });
  const before = client.requests.length;
  try {
    await expect(removeFusePath(capped, "/dir/0")).rejects.toMatchObject({ code: "EFBIG" });
    expect(client.requests.slice(before)).toHaveLength(5);
    expect(client.requests.slice(before).some(request => request.operation === "deleteObject")).toBe(false);
  } finally { await capped.destroy(); }
});

it("does not advertise or perform conditional atomic tree deletion", async () => {
  const client = await fixture(2);
  await client.putObject({ Bucket: "bucket", Key: "dir/", Body: new Uint8Array() });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  try {
    const entry = await fs.lookup(fs.root, new TextEncoder().encode("dir"));
    expect(entry.attr.treeRemoval).toBe(false);
    await expect(removeFusePath(fs, "/dir", { recursive: true, expected: entry.attr.revision! })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(client.requests.some(request => request.operation === "deleteObject")).toBe(false);
  } finally { await fs.destroy(); }
});

it.each(["scope", "mount", "devices", "quota"] as const)("does not bypass removal preflight through %s", async wrapper => {
  const client = await fixture(4);
  const backing = createS3FuseFileSystem({ transport: client, bucket: "bucket", removalLimits: { maxDeleteObjects: 2 } });
  const fs = wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
    : wrapper === "devices" ? createDeviceFuseFileSystem(backing) : createQuotaFuseFileSystem(backing, { maxBytes: 100 });
  try {
    await expect(removeFusePath(fs, "/dir", { recursive: true })).rejects.toMatchObject({ code: "EFBIG" });
    expect(client.requests.some(request => request.operation === "deleteObject")).toBe(false);
  } finally { await fs.destroy(); await backing.destroy(); }
});

it.each(["success", "failure", "cancel", "missing"] as const)("retires its removal context after %s", async outcome => {
  const client = await fixture(2);
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", removalLimits: { maxDeleteObjects: outcome === "failure" ? 1 : 10 } });
  const controller = new AbortController(), lookup = fs.lookup;
  let context: FuseRemovalContext | undefined;
  fs.lookup = (parent, name, options) => {
    context = options?.removal;
    expect(context?.active).toBe(true);
    if (outcome === "cancel") controller.abort(new Error("cancel removal"));
    return lookup(parent, name, options);
  };
  try {
    const operation = removeFusePath(fs, outcome === "missing" ? "/missing" : "/dir", { recursive: true, force: true, signal: controller.signal });
    if (outcome === "failure") await expect(operation).rejects.toMatchObject({ code: "EFBIG" });
    else if (outcome === "cancel") await expect(operation).rejects.toThrow("cancel removal");
    else await operation;
    expect(context?.active).toBe(false);
    await expect(lookup(fs.root, new TextEncoder().encode("dir"), { removal: context! })).rejects.toMatchObject({ code: "EBADF" });
  } finally { await fs.destroy(); }
});

it.each(["incomplete", "prefix", "collision"] as const)("refuses a %s snapshot before deleting any object", async malformed => {
  const client = await fixture(2, 1000);
  if (malformed === "collision") await client.putObject({ Bucket: "bucket", Key: "dir/0/child", Body: new Uint8Array([1]) });
  const listing = client.listObjectsV2.bind(client);
  client.listObjectsV2 = async (input, options) => {
    const result = await listing(input, options);
    if (input.MaxKeys === 1) return result;
    if (malformed === "incomplete") { const incomplete = { ...result }; delete incomplete.IsTruncated; return incomplete; }
    if (malformed === "prefix") return { ...result, CommonPrefixes: [{ Prefix: "dir/hidden/" }] };
    return result;
  };
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  try {
    await expect(removeFusePath(fs, "/dir", { recursive: true })).rejects.toMatchObject({ code: malformed === "collision" ? "ENOTSUP" : "EIO" });
    expect(client.requests.some(request => request.operation === "deleteObject")).toBe(false);
  } finally { await fs.destroy(); }
});

it("bounds a nonempty directory check without scanning the remaining subtree", async () => {
  const client = await fixture(20, 1000);
  await client.putObject({ Bucket: "bucket", Key: "dir/", Body: new Uint8Array() });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", removalLimits: { maxListEntries: 2 } });
  const start = client.requests.length;
  try {
    await expect(rmdirFusePath(fs, "/dir")).rejects.toMatchObject({ code: "ENOTEMPTY" });
    const requests = client.requests.slice(start);
    expect(requests.filter(request => request.operation === "listObjectsV2")).toHaveLength(1);
    expect(requests.some(request => request.operation === "deleteObject")).toBe(false);
  } finally { await fs.destroy(); }
});
