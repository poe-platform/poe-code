import { expect, it } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createS3Transport, S3ServiceError } from "../src/fs/s3/transport.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
const name = (value: string) => new TextEncoder().encode(value);

it.each(["cancel", "conflict", "scoped cancel"] as const)("reports settled rename progress after a delete-phase %s", async failure => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  for (const key of ["source/a", "source/b"]) await client.putObject({ Bucket: "bucket", Key: key, Body: name(key) });
  const controller = new AbortController(), remove = client.deleteObject.bind(client);
  client.deleteObject = async (input, options) => {
    if (input.Key === "source/b") throw new S3ServiceError("PreconditionFailed", 412);
    const result = await remove(input, options);
    if (failure !== "conflict") controller.abort(new Error("stopped after first delete"));
    return result;
  };
  const backing = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  const fs = failure === "scoped cancel" ? scopeFuseFileSystem(backing, () => {}, controller.signal) : backing;
  try {
    await expect(fs.rename!(fs.root, name("source"), fs.root, name("target"), { signal: controller.signal })).rejects.toMatchObject({
      code: failure === "conflict" ? "EAGAIN" : "ECANCELED", phase: "delete", copiedKeys: ["target/a", "target/b"], deletedKeys: ["source/a"]
    });
    await expect(client.headObject({ Bucket: "bucket", Key: "source/a" })).rejects.toMatchObject({ name: "NoSuchKey" });
    expect((await client.getObject({ Bucket: "bucket", Key: "source/b" })).Body).toEqual(name("source/b"));
  } finally { await fs.destroy(); await backing.destroy(); }
});

it("excludes unacknowledged copies and preserves the source when the transport omits its ETag", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "source", Body: name("source") });
  const copy = client.copyObject.bind(client);
  client.copyObject = async (input, options) => { await copy(input, options); return {}; };
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  try {
    await expect(fs.rename!(fs.root, name("source"), fs.root, name("target"))).rejects.toMatchObject({
      code: "EIO", phase: "copy", copiedKeys: [], deletedKeys: []
    });
    expect((await client.getObject({ Bucket: "bucket", Key: "target" })).Body).toEqual(name("source"));
    expect((await client.getObject({ Bucket: "bucket", Key: "source" })).Body).toEqual(name("source"));
    expect(client.requests.filter(request => request.operation === "deleteObject")).toEqual([]);
  } finally { await fs.destroy(); }
});

it("copies every source before deleting any member of a directory rename", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  for (const key of ["source/a", "source/b"]) await client.putObject({ Bucket: "bucket", Key: key, Body: name(key) });
  const copy = client.copyObject.bind(client);
  client.copyObject = (input, options) => {
    if (input.Key === "target/b") throw new S3ServiceError("AccessDenied", 403);
    return copy(input, options);
  };
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  try {
    await expect(fs.rename!(fs.root, name("source"), fs.root, name("target"))).rejects.toMatchObject({
      code: "EACCES", phase: "copy", copiedKeys: ["target/a"], deletedKeys: []
    });
    expect(client.requests.filter(request => request.operation === "deleteObject")).toEqual([]);
    expect((await client.getObject({ Bucket: "bucket", Key: "source/a" })).Body).toEqual(name("source/a"));
  } finally { await fs.destroy(); }
});

it("refuses a destination replaced after rename preflight", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "source", Body: name("source") });
  await client.putObject({ Bucket: "bucket", Key: "target", Body: name("old") });
  const copy = client.copyObject.bind(client);
  client.copyObject = async (input, options) => {
    await client.putObject({ Bucket: "bucket", Key: "target", Body: name("foreign") });
    return copy(input, options);
  };
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  try {
    await expect(fs.rename!(fs.root, name("source"), fs.root, name("target"))).rejects.toMatchObject({ code: "EAGAIN" });
    expect((await client.getObject({ Bucket: "bucket", Key: "source" })).Body).toEqual(name("source"));
    expect((await client.getObject({ Bucket: "bucket", Key: "target" })).Body).toEqual(name("foreign"));
  } finally { await fs.destroy(); }
});

it("streams conditional PUT copies within transfer bounds when CopyObject is unavailable", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const bytes = new Uint8Array(150000).fill(42);
  await client.putObject({ Bucket: "bucket", Key: "source", Body: bytes, Metadata: { custom: "preserved" } });
  const sizes: number[] = [], put = client.putObjectStream.bind(client);
  client.putObjectStream = (input, options) => put({ ...input, Body: {
    async *[Symbol.asyncIterator]() { for await (const chunk of input.Body) { sizes.push(chunk.length); yield chunk; } }
  } }, options);
  const transport = createS3Transport(client, { ...client.capabilities, conditionalCopy: false });
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", maxReadBytes: 1, maxStreamBytes: bytes.length });
  try {
    await fs.rename!(fs.root, name("source"), fs.root, name("target"));
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.every(size => size <= 65536)).toBe(true);
    const result = await client.getObject({ Bucket: "bucket", Key: "target" });
    expect(result.Body).toEqual(bytes);
    expect(result.Metadata).toEqual({ custom: "preserved" });
    await expect(client.headObject({ Bucket: "bucket", Key: "source" })).rejects.toMatchObject({ name: "NoSuchKey" });
  } finally { await fs.destroy(); }
});
