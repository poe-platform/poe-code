import { readFuseFile, statFusePath, writeFuseFile, resolveFusePath, compareFuseInodes, setattrFusePath } from '@poe-code/safe-fs/core';
import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import {
  FsError,
  createMemoryFuseFileSystem,
  MockS3Client,
  createReadOnlyFuseFileSystem,
  createS3FuseFileSystem,
  createWebDavFuseFileSystem,
  createS3HttpTransport
} from "@poe-code/safe-fs";
import type { WebDavFetch } from "@poe-code/safe-fs";
import { multistatus, resource } from "./migration/fs/webdav/mock.js";

const properties =
  '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:v="urn:virtual-bash:metadata"><d:response><d:href>/dav/file</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>3</d:getcontentlength><d:getetag>"version"</d:getetag><d:getlastmodified>Thu, 01 Jan 1970 00:00:01 GMT</d:getlastmodified><v:timestamps>{"version":1,"etag":"\\"version\\"","type":"file","atimeMs":2000,"mtimeMs":3000}</v:timestamps></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';

describe("explicit network adapters", () => {
  it("uses only injected WebDAV transport and explicit headers", async () => {
    const fetch = vi.fn<WebDavFetch>(async (url, init) =>
      init.method === "PROPFIND"
        ? new Response(new URL(url).pathname === "/dav/" ? multistatus(resource("/dav/", true)) : properties, { status: 207 })
        : new Response(new Uint8Array([0, 128, 255]), { headers: { ETag: '"version"' } })
    );
    const filesystem = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/",
      fetch,
      headers: { Authorization: "Bearer explicit" }
    });
    expect(await readFuseFile(filesystem, "/file", { maxBytes: 3 })).toEqual(new Uint8Array([0, 128, 255]));
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [url, init] of fetch.mock.calls) {
      expect(["https://example.invalid/dav/", "https://example.invalid/dav/file"]).toContain(url);
      expect(init).toMatchObject({ redirect: "manual", credentials: "omit" });
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer explicit");
    }
    expect(String(fetch.mock.calls[0]?.[1].body)).toContain("urn:virtual-bash:metadata");
    expect(await statFusePath(filesystem, "/file")).toMatchObject({ atimeNs: 2000000000n, mtimeNs: 3000000000n });
    await filesystem.destroy();
  });

  it("compares retained WebDAV references through readonly views without treating protocol text as inode authority", async () => {
    const identity =
      '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/file</d:href><d:propstat><d:prop><d:resource-id><d:href>urn:uuid:00000000-0000-0000-0000-000000000001</d:href></d:resource-id></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';
    const fetch: WebDavFetch = async (url, init) =>
      new Response(new URL(url).pathname === "/dav/" ? multistatus(resource("/dav/", true)) : String(init.body).includes("<d:resource-id/>") ? identity : properties, {
        status: 207
      });
    const left = createWebDavFuseFileSystem({ baseUrl: "https://left.invalid/dav/", fetch });
    const right = createWebDavFuseFileSystem({ baseUrl: "https://right.invalid/dav/", fetch });
    const readonly = createReadOnlyFuseFileSystem(left);
    try {
      const original = await resolveFusePath(left, "/file");
      const alias = await resolveFusePath(readonly, "/file");
      const independent = await resolveFusePath(right, "/file");
      expect(await compareFuseInodes(left, original.ino, readonly, alias.ino, {})).toBe(true);
      expect(await compareFuseInodes(left, original.ino, right, independent.ino, {})).toBeUndefined();
      await Promise.all([original.forget(), alias.forget(), independent.forget()]);
    } finally { await readonly.destroy(); await left.destroy(); await right.destroy(); }
  });

  it("preserves WebDAV error identity and rejects out-of-root responses", async () => {
    const missing = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/",
      fetch: async () => new Response(null, { status: 404 })
    });
    await expect(statFusePath(missing, "/file")).rejects.toBeInstanceOf(FsError);
    const escaped = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/",
      fetch: async () =>
        new Response(properties.replace("/dav/file", "/outside/file"), { status: 207 })
    });
    await expect(statFusePath(escaped, "/file")).rejects.toMatchObject({ code: "EACCES" });
    await missing.destroy(); await escaped.destroy();
  });

  it("preserves S3 wire metadata names and advisory modes", async () => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    await writeFuseFile(filesystem, "/file", new Uint8Array([1]), { mode: 0o600 });
    await setattrFusePath(filesystem, "/file", { atimeNs: 2000000000n, mtimeNs: 3000000000n });
    const metadata = await transport.headObject({ Bucket: "test", Key: "file" });
    expect(metadata.Metadata).toMatchObject({
      "virtual-bash-mode": "384",
      "virtual-bash-atime": "2000",
      "virtual-bash-mtime": "3000"
    });
    expect(await statFusePath(filesystem, "/file")).toMatchObject({ permissions: false, atimeNs: 2000000000n, mtimeNs: 3000000000n });
    await filesystem.destroy();
  });

  it("does not turn copied S3 provider metadata into authority proof", async () => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    await writeFuseFile(filesystem, "/file", new Uint8Array([1]));
    const headObject = transport.headObject.bind(transport);
    transport.headObject = async (input, options) => ({ ...(await headObject(input, options)) });
    const peer = createS3FuseFileSystem({ transport, bucket: "test" });
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new Uint8Array([1]));
    const readonly = createReadOnlyFuseFileSystem(peer);
    try {
      const original = await resolveFusePath(filesystem, "/file"), other = await resolveFusePath(readonly, "/file"), local = await resolveFusePath(memory, "/file");
      expect(await compareFuseInodes(filesystem, original.ino, readonly, other.ino, {})).toBeUndefined();
      expect(await compareFuseInodes(memory, local.ino, readonly, other.ino, {})).toBe(false);
      await Promise.all([original.forget(), other.forget(), local.forget()]);
    } finally { await readonly.destroy(); await memory.destroy(); await filesystem.destroy(); await peer.destroy(); }
  });

  it("constructs S3 HTTP without requests or ambient credential discovery", async () => {
    const request = vi.fn(() => {
      throw new Error("Unexpected network request");
    });
    const transport = createS3HttpTransport({
      endpoint: "https://s3.example.invalid",
      region: "test",
      credentials: { accessKeyId: "explicit", secretAccessKey: "explicit-secret" },
      request
    });
    expect(transport.capabilities?.conditionalPut).toBe(false);
    await expect(
      transport.putObject({
        Bucket: "bucket",
        Key: "file",
        Body: new Uint8Array([1]),
        IfNoneMatch: "*"
      })
    ).rejects.toMatchObject({ name: "NotImplemented" });
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses insecure HTTP unless explicitly enabled", () => {
    expect(() =>
      createS3HttpTransport({
        endpoint: "http://s3.example.invalid",
        region: "test",
        credentials: { accessKeyId: "explicit", secretAccessKey: "explicit-secret" }
      })
    ).toThrow();
  });

  it("sends signed S3 HTTP requests and decodes binary responses over loopback", async () => {
    const received: Array<{
      method: string | undefined;
      url: string | undefined;
      authorization: string | undefined;
      token: string | string[] | undefined;
    }> = [];
    const server = createServer((request, response) => {
      received.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        token: request.headers["x-amz-security-token"]
      });
      response.writeHead(200, {
        "content-length": "3",
        etag: '"version"',
        "x-amz-meta-virtual-bash-mode": "384"
      });
      response.end(new Uint8Array([0, 255, 1]));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("Missing loopback listener");
      const transport = createS3HttpTransport({
        endpoint: `http://127.0.0.1:${address.port}`,
        region: "test",
        allowInsecureHttp: true,
        credentials: {
          accessKeyId: "explicit",
          secretAccessKey: "explicit-secret",
          sessionToken: "session"
        },
        clock: () => new Date("2026-01-01T00:00:00Z")
      });
      const response = await transport.getObject({ Bucket: "bucket", Key: "dir/a b" });
      expect(response.Body).toBeInstanceOf(Uint8Array);
      expect(Array.from(response.Body as Uint8Array)).toEqual([0, 255, 1]);
      expect(response.Metadata).toMatchObject({ "virtual-bash-mode": "384" });
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        method: "GET",
        url: "/bucket/dir/a%20b",
        token: "session"
      });
      expect(
        received[0]?.authorization?.startsWith(
          "AWS4-HMAC-SHA256 Credential=explicit/20260101/test/s3/aws4_request"
        )
      ).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });
});
