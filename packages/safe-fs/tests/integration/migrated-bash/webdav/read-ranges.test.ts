import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { readFuseFileStream } from "../../../../src/runtime-core.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import { MockDav } from "./mock.js";

for (const ignoreRange of [false, true]) {
  test(`public WebDAV range reads use native HTTP fetch (fallback=${ignoreRange})`, async () => {
    const data = new Uint8Array(1024 * 1024);
    for (let i = 0; i < data.length; i++) data[i] = i % 251;
    const mock = new MockDav();
    mock.files.set("/file", data);
    const etag = mock.etag("/file")!;
    let delivered = 0;
    const requests: Array<{ range: string | undefined; etag: string | undefined }> = [];
    const server = createServer(async (request, response) => {
      if (request.method !== "GET") {
        const metadata = await mock.fetch(`http://127.0.0.1${request.url}`, { method: "PROPFIND", headers: { Depth: "0" } });
        response.writeHead(metadata.status, Object.fromEntries(metadata.headers));
        response.end(await metadata.text());
        return;
      }
      requests.push({ range: request.headers.range, etag: request.headers["if-match"] });
      const range = ignoreRange ? undefined : request.headers.range;
      const [first, last] = range?.slice(6).split("-") ?? [];
      const start = first === undefined ? 0 : Number(first);
      const end = last ? Number(last) + 1 : data.length;
      const body = data.subarray(start, end);
      delivered += body.length;
      response.writeHead(range ? 206 : 200, {
        ETag: etag, "Content-Length": body.length,
        ...(range ? { "Content-Range": `bytes ${start}-${end - 1}/${data.length}` } : {}),
      });
      response.end(body);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const fs = createWebDavFuseFileSystem({ baseUrl: `http://127.0.0.1:${address.port}/dav/`, fetch: globalThis.fetch });
    try {
      const start = data.length - 4096;
      const chunks: Uint8Array[] = [];
      for await (const chunk of readFuseFileStream(fs, "/file", { start, endExclusive: data.length })) chunks.push(chunk);
      assert.deepEqual(Buffer.concat(chunks), Buffer.from(data.subarray(start)));
      assert.equal(delivered, ignoreRange ? data.length : 4096);
      assert.deepEqual(requests, [{ range: `bytes=${start}-${data.length - 1}`, etag }]);
    } finally {
      await fs.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}
