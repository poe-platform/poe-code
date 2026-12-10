import { removeFusePath, rmdirFusePath } from "../../../../src/fs/fuse-path-mutations.js";
import { statFusePath, readFuseFile, readFuseFileStream } from "../../../../src/fs/fuse-runtime.js";
import { expect, test } from "vitest";
import { MockS3Client } from "../../../../src/fs/s3/mock.js";
import { createS3FuseFileSystem } from "../../../../src/fs/s3/fuse.js";
import { scopeFuseFileSystem } from "../../../../src/fs/fuse-scoped.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";

async function fixture(count: number, pageSize = 1000) {
  const transport = new MockS3Client({ buckets: ["test"], pageSize });
  for (let index = 0; index < count; index++) {
    await transport.putObject({ Bucket: "test", Key: `dir/${index}`, Body: new Uint8Array([1]) });
  }
  return transport;
}

test("default removal limits allow bulk deletion beyond former caps", async () => {
  const transport = await fixture(40, 1);
  const fs = createS3FuseFileSystem({ transport, bucket: "test" });
  const start = transport.requests.length;
  await removeFusePath(fs, "/dir", { recursive: true });
  const requests = transport.requests.slice(start);
  expect(requests.length).toBeGreaterThan(32);
  expect(requests.filter(request => request.operation === "deleteObject")).toHaveLength(40);
  await expect(statFusePath(fs, "/dir")).rejects.toMatchObject({ code: "ENOENT" });
});

test("nonrecursive removal inspects only a small page to detect children", async () => {
  const transport = await fixture(1500);
  const fs = createS3FuseFileSystem({ transport, bucket: "test" });
  const start = transport.requests.length;
  await expect(rmdirFusePath(fs, "/dir")).rejects.toMatchObject({ code: "ENOTEMPTY" });
  const requests = transport.requests.slice(start);
  expect(requests.length).toBeLessThan(10);
  expect(requests.filter(request => request.operation === "listObjectsV2")
    .every(request => "MaxKeys" in request.input && request.input.MaxKeys! <= 2)).toBe(true);
});

test("configured delete cap and aggregate request reservation reject before mutation", async () => {
  for (const limits of [{ maxDeleteObjects: 2 }, { maxRequests: 8 }]) {
    const transport = await fixture(4, 1);
    const fs = createS3FuseFileSystem({ transport, bucket: "test", removalLimits: limits });
    const start = transport.requests.length;
    await expect(removeFusePath(fs, "/dir", { recursive: true })).rejects.toMatchObject({ code: "EFBIG" });
    const requests = transport.requests.slice(start);
    expect(requests.length).toBeLessThanOrEqual(limits.maxRequests ?? 32);
    expect(requests.some(request => request.operation === "deleteObject")).toBe(false);
  }
});

test("larger configured budgets allow intentional bulk removal", async () => {
  const transport = await fixture(40, 3);
  const fs = createS3FuseFileSystem({ transport, bucket: "test",
    removalLimits: { maxRequests: 100, maxListEntries: 100, maxDeleteObjects: 40 } });
  const start = transport.requests.length;
  await removeFusePath(fs, "/dir", { recursive: true });
  expect(transport.requests.slice(start).filter(request => request.operation === "deleteObject")).toHaveLength(40);
});

test("listing entries are counted across pages and lookup before deletion", async () => {
  const transport = await fixture(10, 1);
  const fs = createS3FuseFileSystem({ transport, bucket: "test", removalLimits: { maxListEntries: 4 } });
  const start = transport.requests.length;
  await expect(removeFusePath(fs, "/dir", { recursive: true })).rejects.toMatchObject({ code: "EFBIG" });
  expect(transport.requests.slice(start).some(request => request.operation === "deleteObject")).toBe(false);
});

test("small removals and concurrent calls have independent budgets", async () => {
  const transport = await fixture(2);
  const fs = createS3FuseFileSystem({ transport, bucket: "test", removalLimits: { maxRequests: 8 } });
  await Promise.all([removeFusePath(fs, "/dir/0"), removeFusePath(fs, "/dir/1")]);
  await transport.putObject({ Bucket: "test", Key: "empty/", Body: new Uint8Array() });
  await rmdirFusePath(fs, "/empty");
  await expect(statFusePath(fs, "/empty")).rejects.toMatchObject({ code: "ENOENT" });
});

test("removal budgets reject invalid configuration", () => {
  const transport = new MockS3Client({ buckets: ["test"] });
  for (const value of [0, -1, 1.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    for (const key of ["maxRequests", "maxListEntries", "maxDeleteObjects"]) {
      expect(() => createS3FuseFileSystem({ transport, bucket: "test", removalLimits: { [key]: value } }))
        .toThrow(expect.objectContaining({ code: "EINVAL" }));
    }
  }
});

test("#709: S3 maxRequests admits the exact lookup budget and rejects one fewer request", async () => {
  const transport = await fixture(6);
  for (const invalid of [0, -1, 1.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => createS3FuseFileSystem({ transport, bucket: "test", maxRequests: invalid }))
      .toThrow(expect.objectContaining({ code: "EINVAL" }));
  }

  const control = createS3FuseFileSystem({ transport, bucket: "test" });
  const beforeControl = transport.requests.length;
  await expect(statFusePath(control, "/dir/0")).resolves.toMatchObject({ type: "file", size: 1n });
  const lookupRequests = transport.requests.slice(beforeControl);
  expect(lookupRequests.length).toBeGreaterThan(1);

  for (const maxRequests of [lookupRequests.length, lookupRequests.length - 1]) {
    const capped = createS3FuseFileSystem({ transport, bucket: "test", maxRequests });
    const before = transport.requests.length;
    const lookup = statFusePath(capped, "/dir/0");
    if (maxRequests === lookupRequests.length) {
      await expect(lookup).resolves.toMatchObject({ type: "file", size: 1n });
    } else {
      await expect(lookup).rejects.toMatchObject({ code: "EFBIG" });
    }
    expect(transport.requests.slice(before)).toEqual(lookupRequests.slice(0, maxRequests));

    for (const path of ["/dir/1", "/dir/0"]) {
      await expect(statFusePath(capped, path)).rejects.toMatchObject({ code: "EFBIG" });
      expect(transport.requests.length - before).toBe(maxRequests);
    }
  }
});

test("#709: scoped S3 lookups admit the exact charge budget and reject one fewer charge", async () => {
  const transport = await fixture(6);
  const beforeControl = transport.requests.length;
  // Scopes also charge inode operations that do not start a transport request.
  const requestsBeforeCharge: number[] = [];
  const control = scopeFuseFileSystem(createS3FuseFileSystem({ transport, bucket: "test" }), () => {
    requestsBeforeCharge.push(transport.requests.length - beforeControl);
  }, new AbortController().signal);
  await expect(statFusePath(control, "/dir/0")).resolves.toMatchObject({ type: "file", size: 1n });
  const lookupRequests = transport.requests.slice(beforeControl);
  const requiredCharges = requestsBeforeCharge.length;
  expect(lookupRequests.length).toBeGreaterThan(1);
  expect(requiredCharges).toBeGreaterThanOrEqual(lookupRequests.length);

  for (const maxCharges of [requiredCharges, requiredCharges - 1]) {
    let charges = 0;
    const controller = new AbortController();
    const failure = new Error("maxFileSystemOperations");
    const scoped = scopeFuseFileSystem(createS3FuseFileSystem({ transport, bucket: "test" }), () => {
      if (++charges > maxCharges) {
        controller.abort(failure);
        throw failure;
      }
    }, controller.signal);
    const before = transport.requests.length;
    const lookup = statFusePath(scoped, "/dir/0");
    if (maxCharges === requiredCharges) {
      await expect(lookup).resolves.toMatchObject({ type: "file", size: 1n });
      expect(charges).toBe(maxCharges);
    } else {
      await expect(lookup).rejects.toBe(failure);
      expect(charges).toBe(maxCharges + 1);
    }
    const expectedRequests = maxCharges === requiredCharges
      ? lookupRequests.length : requestsBeforeCharge[maxCharges]!;
    expect(transport.requests.slice(before)).toEqual(lookupRequests.slice(0, expectedRequests));

    for (const path of ["/dir/1", "/dir/0"]) {
      await expect(statFusePath(scoped, path)).rejects.toBe(failure);
      expect(charges).toBe(maxCharges + 1);
      expect(transport.requests.length - before).toBe(expectedRequests);
    }
  }
});

for (const limited of ["none", "outer", "inner"]) test(`nested scoped lazy S3 reads preserve ${limited} transport budget`, async () => {
  const transport = await fixture(1);
  const raw = createS3FuseFileSystem({ transport, bucket: "test" });
  const failure = new Error(`${limited} transport limit`);
  let outerCharges = 0;
  let innerCharges = 0;
  const signal = new AbortController().signal;
  const inner = scopeFuseFileSystem(raw, () => {
    if (++innerCharges > 2 && limited === "inner") throw failure;
  }, signal);
  const outer = scopeFuseFileSystem(createReadOnlyFuseFileSystem(inner), () => {
    if (++outerCharges > 2 && limited === "outer") throw failure;
  }, signal);
  const before = transport.requests.length;
  const source = readFuseFileStream(outer, "/dir/0");
  expect(transport.requests.length).toBe(before);
  const read = async () => {
    const bytes: number[] = [];
    for await (const chunk of source) bytes.push(...chunk);
    return bytes;
  };
  if (limited === "none") {
    await expect(read()).resolves.toEqual([1]);
    const requests = transport.requests.length - before;
    expect(requests).toBeGreaterThan(2);
    expect(outerCharges).toBeGreaterThanOrEqual(requests);
    expect(innerCharges).toBe(outerCharges);
  } else {
    await expect(read()).rejects.toBe(failure);
    expect(transport.requests.length - before).toBeLessThanOrEqual(2);
    expect(limited === "outer" ? outerCharges : innerCharges).toBe(3);
    expect(transport.requests.slice(before).some(request => request.operation === "getObject")).toBe(false);
  }
});

test("concurrent S3 scopes isolate paused request contexts", async () => {
  const transport = await fixture(2);
  const raw = createS3FuseFileSystem({ transport, bucket: "test" });
  const head = transport.headObject.bind(transport);
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const paused = new Promise<void>(resolve => { release = resolve; });
  transport.headObject = async (input, options) => {
    if (input.Key === "dir/0") { enter(); await paused; }
    return head(input, options);
  };
  let leftCharges = 0;
  let rightCharges = 0;
  let refuseLeft = false;
  const failure = new Error("left scope limit");
  const signal = new AbortController().signal;
  const left = scopeFuseFileSystem(raw, () => { leftCharges++; if (refuseLeft) throw failure; }, signal);
  const right = scopeFuseFileSystem(raw, () => { rightCharges++; }, signal);
  const pending = expect(readFuseFile(left, "/dir/0")).rejects.toBe(failure);
  await entered;
  const admitted = leftCharges;
  try {
    const before = transport.requests.length;
    await expect(statFusePath(right, "/dir/1")).resolves.toMatchObject({ type: "file", size: 1n });
    expect(leftCharges).toBe(admitted);
    expect(rightCharges).toBeGreaterThanOrEqual(transport.requests.length - before);
    expect(rightCharges).toBeGreaterThan(3);
  } finally { refuseLeft = true; release(); await pending; }
  expect(leftCharges).toBe(admitted + 1);
});
