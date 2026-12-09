import { expect, it } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { readFuseFile } from "../src/fs/fuse-runtime.js";
import { getEventListeners } from "node:events";

it("owns request admission without an external facade", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", maxRequests: 1 });
  try {
    await expect(fs.lookup(fs.root, new TextEncoder().encode("missing"))).rejects.toMatchObject({ code: "EFBIG" });
    expect(transport.requests).toHaveLength(1);
  } finally { await fs.destroy(); }
});

it("snapshots policy options before the caller can change them", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  await transport.putObject({ Bucket: "bucket", Key: "file", Body: Uint8Array.of(1) });
  const options = { transport, bucket: "bucket", readOnly: true, maxRequests: 10 };
  const fs = createS3FuseFileSystem(options);
  options.readOnly = false;
  options.maxRequests = 0;
  try {
    expect(await readFuseFile(fs, "/file", { maxBytes: 10 })).toEqual(Uint8Array.of(1));
    await expect(fs.create!(fs.root, new TextEncoder().encode("new"), { flag: "wx" })).rejects.toMatchObject({ code: "EROFS" });
  } finally { await fs.destroy(); }
});

for (const option of ["pageSize", "maxRequests", "maxReadBytes", "maxStreamBytes", "maxListEntries"] as const) {
  for (const value of [NaN, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    it(`rejects invalid ${option}=${value} before any transport call`, () => {
      const transport = new MockS3Client({ buckets: ["bucket"] });
      expect(() => createS3FuseFileSystem({ transport, bucket: "bucket", [option]: value })).toThrow(expect.objectContaining({ code: "EINVAL" }));
      expect(transport.requests).toHaveLength(0);
    });
  }
}

for (const prefix of ["/root", "root//child", "root/../child", "root/./child", "\ud800", "root\0"]) {
  it(`rejects invalid prefix ${JSON.stringify(prefix)}`, () => {
    const transport = new MockS3Client({ buckets: ["bucket"] });
    expect(() => createS3FuseFileSystem({ transport, bucket: "bucket", prefix })).toThrow(expect.objectContaining({ code: "EINVAL" }));
    expect(transport.requests).toHaveLength(0);
  });
}

it("aborts a retained GET on release without aborting its caller", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  await transport.putObject({ Bucket: "bucket", Key: "file", Body: Uint8Array.of(1, 2) });
  const get = transport.getObjectStream.bind(transport);
  let forwarded: AbortSignal | undefined;
  transport.getObjectStream = (input, options) => { forwarded = options?.abortSignal; return get(input, options); };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket" });
  const caller = new AbortController();
  try {
    const entry = await fs.lookup(fs.root, new TextEncoder().encode("file"));
    const fh = await fs.open(entry.ino, { signal: caller.signal });
    expect(await fs.read(entry.ino, fh, 0n, 1)).toEqual(Uint8Array.of(1));
    await fs.release(entry.ino, fh);
    expect(forwarded?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expect(getEventListeners(caller.signal, "abort")).toEqual([]);
  } finally { await fs.destroy(); }
});

it("releases GET listeners and aborts transport after oversized buffered acquisition", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  await transport.putObject({ Bucket: "bucket", Key: "file", Body: Uint8Array.of(1, 2) });
  const get = transport.getObjectStream.bind(transport);
  let forwarded: AbortSignal | undefined;
  transport.getObjectStream = (input, options) => { forwarded = options?.abortSignal; return get(input, options); };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", maxReadBytes: 1 });
  const caller = new AbortController();
  try {
    const entry = await fs.lookup(fs.root, new TextEncoder().encode("file"));
    await expect(fs.open(entry.ino, { access: "readwrite", signal: caller.signal })).rejects.toMatchObject({ code: "EFBIG" });
    expect(forwarded?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expect(getEventListeners(caller.signal, "abort")).toEqual([]);
  } finally { await fs.destroy(); }
});
