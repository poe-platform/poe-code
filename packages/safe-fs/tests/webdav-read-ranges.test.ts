import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { readFuseFileStream, resolveFusePath } from "../src/core.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

function fixture(options: {
  size?: number;
  ignoreRange?: boolean;
  headers?: Record<string, string | null>;
  chunks?: Uint8Array[];
  maxResponseBytes?: number;
  onPull?: () => void;
} = {}) {
  const data = new Uint8Array(options.size ?? 16);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const dav = new MockDav();
  dav.files.set("/file", data);
  const requests: Headers[] = [];
  const cancel = vi.fn();
  let delivered = 0, pulls = 0;
  const fs = createWebDavFuseFileSystem({
    baseUrl: "https://example.test/dav/",
    ...(options.maxResponseBytes === undefined ? {} : { maxResponseBytes: options.maxResponseBytes }),
    fetch: async (url, init) => {
      if (init.method !== "GET") return dav.fetch(url, init);
      const request = new Headers(init.headers);
      requests.push(request);
      const range = options.ignoreRange ? null : request.get("Range");
      const [first, last] = range?.slice(6).split("-") ?? [];
      const start = first === undefined ? 0 : Number(first);
      const end = last ? Math.min(Number(last) + 1, data.length) : data.length;
      const headers = new Headers({ ETag: dav.etag("/file")!, "Content-Length": String(end - start) });
      if (range) headers.set("Content-Range", `bytes ${start}-${end - 1}/${data.length}`);
      for (const [key, value] of Object.entries(options.headers ?? {})) {
        if (value === null) headers.delete(key); else headers.set(key, value);
      }
      const chunks = options.chunks ?? [data.slice(start, end)];
      let index = 0;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = chunks[index++];
          if (!chunk) { controller.close(); return; }
          delivered += chunk.length; pulls++;
          controller.enqueue(chunk);
          options.onPull?.();
        }, cancel,
      }, { highWaterMark: 0 }), { status: range ? 206 : 200, headers });
    },
  });
  return { fs, data, requests, cancel, work: () => ({ delivered, pulls }) };
}

async function collect(fs: ReturnType<typeof fixture>["fs"], options: Parameters<typeof readFuseFileStream>[2]) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of readFuseFileStream(fs, "/file", options)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

describe("WebDAV HTTP read ranges", () => {
  it.each([1, 4, 16])("downloads only a 4 KiB suffix from a %i MiB file", async mib => {
    const remote = fixture({ size: mib * 1024 * 1024 });
    try {
      const start = remote.data.length - 4096;
      const result = await collect(remote.fs, { start, endExclusive: remote.data.length });
      expect(createHash("sha256").update(result).digest("hex")).toBe(createHash("sha256").update(remote.data.subarray(start)).digest("hex"));
      expect(remote.work()).toEqual({ delivered: 4096, pulls: 1 });
      expect(remote.requests[0]!.get("Range")).toBe(`bytes=${start}-${remote.data.length - 1}`);
      expect(remote.requests[0]!.get("If-Match")).toBeTruthy();
      expect(remote.requests[0]!.get("Accept-Encoding")).toBe("identity");
    } finally { await remote.fs.destroy(); }
  });

  it.each([
    { start: 3, endExclusive: 7 }, { start: 12 }, { start: 12, endExclusive: 30 },
    { start: 0, endExclusive: 16 }, { start: 4, endExclusive: 4 }, { start: 16 }, { start: 30 },
  ])("preserves range and EOF semantics: %j", async options => {
    const remote = fixture();
    try {
      expect(await collect(remote.fs, options)).toEqual(Buffer.from(remote.data.slice(options.start, options.endExclusive)));
    } finally { await remote.fs.destroy(); }
  });

  it("preserves full-file metadata on a partial handle", async () => {
    const remote = fixture();
    const entry = await resolveFusePath(remote.fs, "/file");
    try {
      const fh = await remote.fs.openReadRange!(entry.ino, 3n, 7n);
      try {
        const stat = await remote.fs.getattr(entry.ino, fh);
        expect(stat.size).toBe(16n);
        expect(stat.revision).toBe(entry.attr.revision);
        expect(await remote.fs.read(entry.ino, fh, 3n, 20)).toEqual(remote.data.slice(3, 7));
      } finally { await remote.fs.release(entry.ino, fh); }
    } finally { await entry.forget(); await remote.fs.destroy(); }
  });

  it.each([true, false])("retains explicit response budgets (fallback=%s)", async ignoreRange => {
    const remote = fixture({ ignoreRange, maxResponseBytes: 4 });
    try {
      const result = collect(remote.fs, { start: 12, endExclusive: 16 });
      if (ignoreRange) await expect(result).rejects.toMatchObject({ code: "EFBIG" });
      else expect(await result).toEqual(Buffer.from(remote.data.slice(12)));
    } finally { await remote.fs.destroy(); }
  });

  it("bounds the 200 fallback and cancels the unread suffix", async () => {
    const remote = fixture({ ignoreRange: true, chunks: [new Uint8Array([0, 1, 2, 3]), new Uint8Array([4, 5, 6, 7]), new Uint8Array(8)] });
    try {
      expect(await collect(remote.fs, { start: 3, endExclusive: 6 })).toEqual(Buffer.from([3, 4, 5]));
      expect(remote.work()).toEqual({ delivered: 8, pulls: 2 });
      expect(remote.cancel).toHaveBeenCalledTimes(1);
    } finally { await remote.fs.destroy(); }
  });

  it.each([
    null, "bytes 11-15/16", "bytes 12-14/16", "bytes 12-16/16", "bytes 15-12/16",
    "bytes 12-15/*", "bytes */16", "items 12-15/16", "bytes 12-15/16, 0-1/16",
    "bytes 12-15/9007199254740992", "bytes +12-15/16", "bytes 12-15/1e2", "bytes 12-15/",
  ])("rejects malformed or incorrect Content-Range before pulling: %s", async contentRange => {
    const remote = fixture({ headers: { "Content-Range": contentRange } });
    try {
      await expect(collect(remote.fs, { start: 12, endExclusive: 16 })).rejects.toMatchObject({ code: "EIO" });
      expect(remote.work().pulls).toBe(0);
      expect(remote.cancel).toHaveBeenCalledTimes(1);
    } finally { await remote.fs.destroy(); }
  });

  it.each([
    { "Content-Length": "3" }, { "Content-Length": "5" }, { "Content-Encoding": "gzip" },
    { "Content-Type": "multipart/byteranges; boundary=sample" },
  ])("rejects inconsistent range response headers: %j", async headers => {
    const remote = fixture({ headers });
    try {
      await expect(collect(remote.fs, { start: 12, endExclusive: 16 })).rejects.toMatchObject({ code: "EIO" });
      expect(remote.work().pulls).toBe(0);
      expect(remote.cancel).toHaveBeenCalledTimes(1);
    } finally { await remote.fs.destroy(); }
  });

  it("streams a valid range without Content-Length and tolerates empty chunks", async () => {
    const remote = fixture({ headers: { "Content-Length": null }, chunks: [new Uint8Array([12]), new Uint8Array([13, 14, 15]), new Uint8Array()] });
    try {
      expect(await collect(remote.fs, { start: 12, endExclusive: 16 })).toEqual(Buffer.from([12, 13, 14, 15]));
    } finally { await remote.fs.destroy(); }
  });

  it("cancels a range response when the consumer stops early", async () => {
    const remote = fixture({ chunks: [new Uint8Array([12]), new Uint8Array([13, 14, 15])] });
    try {
      for await (const chunk of readFuseFileStream(remote.fs, "/file", { start: 12, endExclusive: 16 })) {
        expect(chunk).toEqual(new Uint8Array([12]));
        break;
      }
      expect(remote.work()).toEqual({ delivered: 1, pulls: 1 });
      expect(remote.cancel).toHaveBeenCalledTimes(1);
    } finally { await remote.fs.destroy(); }
  });

  it.each(["4", null])("checks actual body length even when the caller stops at endExclusive (length=%s)", async length => {
    for (const chunks of [[new Uint8Array(3)], [new Uint8Array(5)], [new Uint8Array(4), new Uint8Array(1)]]) {
      const remote = fixture({ headers: { "Content-Length": length }, chunks });
      try {
        await expect(collect(remote.fs, { start: 12, endExclusive: 16 })).rejects.toMatchObject({ code: "EIO" });
      } finally { await remote.fs.destroy(); }
    }
  });

  it.each([null, '"stale"', 'W/"weak"'])("rejects missing or stale revisions before pulling: %s", async etag => {
    const remote = fixture({ headers: { ETag: etag } });
    try {
      await expect(collect(remote.fs, { start: 12, endExclusive: 16 })).rejects.toMatchObject({ code: "EAGAIN" });
      expect(remote.work().pulls).toBe(0);
      expect(remote.cancel).toHaveBeenCalledTimes(1);
    } finally { await remote.fs.destroy(); }
  });

  it("rejects changed snapshot size under the same ETag", async () => {
    const remote = fixture({ headers: { "Content-Range": "bytes 12-15/17" } });
    try {
      await expect(collect(remote.fs, { start: 12, endExclusive: 16 })).rejects.toMatchObject({ code: "EAGAIN" });
      expect(remote.work().pulls).toBe(0);
    } finally { await remote.fs.destroy(); }
  });

  it.each([false, true])("preserves abort reasons and cancels once (fallback=%s)", async ignoreRange => {
    const controller = new AbortController(), reason = new Error("stop range");
    let pulls = 0;
    const remote = fixture({ ignoreRange, chunks: [new Uint8Array(1), new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)], onPull() { if (++pulls === 3) controller.abort(reason); } });
    try {
      await expect(collect(remote.fs, { start: 12, endExclusive: 16, signal: controller.signal })).rejects.toBe(reason);
      expect(remote.cancel).toHaveBeenCalledTimes(1);
    } finally { await remote.fs.destroy(); }
  });
});
