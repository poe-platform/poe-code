import { readFuseFile, readFuseFileStream } from "../src/fs/fuse-runtime.js";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { expect, test, vi } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { createS3HttpTransport } from "../src/fs/s3/http/transport.js";
import { createS3Transport, MockS3Client } from "../src/fs/s3/index.js";

for (const { headLength, code } of [
  { headLength: 1, code: "EIO" },
  { headLength: 8, code: "EFBIG" },
]) {
  test(`readFile closes an SDK body before its first read on ${code}`, async () => {
    const client = new MockS3Client({ buckets: ["bucket"] });
    await client.putObject({ Bucket: "bucket", Key: "file", Body: new Uint8Array(headLength) });
    let reads = 0;
    const body = new Readable({ read() {
      reads++;
      this.push(new Uint8Array(8));
      this.push(null);
    } });
    const destroy = vi.spyOn(body, "destroy");
    const filesystem = createS3FuseFileSystem({ bucket: "bucket", transport: {
      ...createS3Transport(client),
      async getObject(input) { return { ...await client.headObject(input), Body: body, ContentLength: 8 }; },
    } });
    await expect(readFuseFile(filesystem, "/file", { maxBytes: 4 })).rejects.toMatchObject({ code });
    expect(reads).toBe(0);
    expect(body.destroyed).toBe(true);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  for (const cleanup of ["destroy", "cancel"] as const) {
    test(`readFile calls ${cleanup} once on ${code} when the body is its own iterator`, async () => {
      const client = new MockS3Client({ buckets: ["bucket"] });
      await client.putObject({ Bucket: "bucket", Key: "file", Body: new Uint8Array(headLength) });
      const dispose = vi.fn();
      const next = vi.fn(async () => ({ done: true as const, value: undefined }));
      const body = {
        [Symbol.asyncIterator]() { return this; },
        next,
        [cleanup]: dispose,
      };
      const filesystem = createS3FuseFileSystem({ bucket: "bucket", transport: {
        ...createS3Transport(client),
        async getObject(input) { return { ...await client.headObject(input), Body: body, ContentLength: 8 }; },
      } });
      await expect(readFuseFile(filesystem, "/file", { maxBytes: 4 })).rejects.toMatchObject({ code });
      expect(next).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledTimes(1);
    });
  }
}

for (const length of [12, undefined]) {
  test.each([
    { scenario: "rejects a contradictory generation", headLength: 1, stream: false, code: "EIO", expectedReads: length === undefined ? 1 : 0 },
    { scenario: "rejects a coherent oversized file before reading", headLength: 12, stream: false, code: "EFBIG", expectedReads: 0 },
    { scenario: "bounds a coherent stream", headLength: 12, stream: true, code: "EFBIG", expectedReads: 2 },
  ])(`$scenario with HTTP ContentLength ${length}`, async ({ headLength, stream, code, expectedReads }) => {
    let reads = 0;
    let getResponse: Readable | undefined;
    const destroy = vi.fn();
    const getHeaders: unknown[] = [];
    const transport = createS3HttpTransport({
      endpoint: "https://s3.example.invalid",
      region: "test",
      credentials: { accessKeyId: "explicit", secretAccessKey: "explicit-secret" },
      request(options, onResponse) {
        const isGet = options.method === "GET";
        if (isGet) getHeaders.push(options.headers);
        const message = Object.assign(new Readable({
          read() {},
          destroy(error, callback) {
            if (isGet) destroy();
            callback(error);
          },
        }), {
          statusCode: options.path?.endsWith("/") ? 404 : 200,
          headersDistinct: { etag: ['"generation"'], ...(options.method === "HEAD" ? { "content-length": [String(headLength)] }
            : length === undefined ? {} : { "content-length": [String(length)] }) },
          complete: true,
        });
        message[Symbol.asyncIterator] = async function* () {
          if (isGet) {
            for (let index = 0; index < 3; index++) {
              reads++;
              yield new Uint8Array(4);
            }
          }
          return undefined;
        };
        if (isGet) getResponse = message;
        const request = Object.assign(new EventEmitter(), {
          end() { onResponse(message as unknown as IncomingMessage); },
          destroy() {},
        });
        return request as unknown as ClientRequest;
      },
    });
    // Keep namespace lookup deterministic; HEAD and GET use the real HTTP transport.
    const bufferedGet = vi.fn(transport.getObject);
    const filesystem = createS3FuseFileSystem({ bucket: "bucket", transport: {
      ...transport,
      listObjectsV2: async () => ({ Contents: [] }),
      getObject: bufferedGet,
    } });
    if (stream) {
      // Streaming skips whole-file size admission; the second chunk crosses maxBytes.
      const chunks = readFuseFileStream(filesystem, "/file", { maxBytes: 5 });
      await expect(chunks.next()).resolves.toEqual({ done: false, value: new Uint8Array(4) });
      await expect(chunks.next()).rejects.toMatchObject({ code });
    } else {
      await expect(readFuseFile(filesystem, "/file", { maxBytes: 5 })).rejects.toMatchObject({ code });
    }
    expect(getHeaders).toEqual([expect.objectContaining({ "if-match": '"generation"' })]);
    expect(bufferedGet).not.toHaveBeenCalled();
    expect(reads).toBe(expectedReads);
    expect(getResponse?.destroyed).toBe(true);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
}
