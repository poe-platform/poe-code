import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { FsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import type { WebDavFuseOptions, WebDavFetch } from "../../../src/fs/webdav/index.js";
import { MockDav } from "../webdav/mock.js";

export const binary = Uint8Array.from({ length: 4099 }, (_, index) => index % 256);

export function errno(...codes: ErrnoCode[]): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof FsError, `expected FsError, got ${String(error)}`);
    assert.ok(codes.includes(error.code), `expected ${codes.join("|")}, got ${error.code}: ${error.message}`);
    assert.ok(Number.isInteger(error.errno));
    assert.ok(error.errno < 0);
    return true;
  };
}

export function cancellation(signal: AbortSignal): (error: unknown) => boolean {
  return (error) => error === signal.reason || errno("ECANCELED")(error);
}

export function deferred<Value>() {
  let resolve!: (value: Value | PromiseLike<Value>) => void;
  const promise = new Promise<Value>((complete) => { resolve = complete; });
  return { promise, resolve };
}

export async function loopbackDav(context: TestContext, options: Partial<Omit<WebDavFuseOptions, "baseUrl" | "fetch">> = {}) {
  const mock = new MockDav();
  const errors: unknown[] = [];
  const handlers = new Set<Promise<void>>();
  const fixture: { intercept?: WebDavFetch } = {};
  const server = createServer((request, response) => {
    const handler = (async () => {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        assert.ok(size <= 2 * 1024 * 1024, "fixture request exceeds bounded body size");
        chunks.push(chunk);
      }
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}${request.url}`;
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const init: RequestInit = {
        method: request.method ?? "GET", headers,
        ...(size === 0 ? {} : { body: new Uint8Array(Buffer.concat(chunks)) }),
      };
      const result = await (fixture.intercept ?? mock.fetch)(url, init);
      if (response.destroyed) {
        await result.body?.cancel();
        return;
      }
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.flushHeaders();
      if (result.body) {
        const reader = result.body.getReader();
        try {
          while (!response.destroyed) {
            const next = await reader.read();
            if (next.done) break;
            response.write(next.value);
          }
        } finally {
          await reader.cancel();
          reader.releaseLock();
        }
      }
      response.end();
    })().catch((error: unknown) => {
      errors.push(error);
      if (!response.destroyed) {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      }
    });
    handlers.add(handler);
    void handler.then(() => handlers.delete(handler));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  context.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
    await Promise.all(handlers);
    assert.deepEqual(errors, [], "loopback protocol fixture errors");
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/dav/`;
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch, ...options });
  return { fs, mock, fixture, baseUrl };
}

export interface AdapterFixture {
  fs: FuseFileSystem;
  root?: string;
}

export const adapters = [
  { name: "memory", async create(): Promise<AdapterFixture> { return { fs: createMemoryFuseFileSystem() }; } },
  { name: "real", async create(context: TestContext): Promise<AdapterFixture> {
    const root = await mkdtemp(join(tmpdir(), "virtual-bash-conformance-"));
    const fs = await openRealFuseFileSystem(root).catch(async error => {
      await rm(root, { recursive: true, force: true });
      throw error;
    });
    context.after(async () => {
      try { await fs.destroy(); } finally { await rm(root, { recursive: true, force: true }); }
    });
    return { fs, root };
  } },
  { name: "s3", async create(): Promise<AdapterFixture> {
    const transport = new MockS3Client({ buckets: ["conformance"], pageSize: 7 });
    return { fs: createS3FuseFileSystem({ transport, bucket: "conformance", prefix: "isolated", pageSize: 11, allowNonAtomicRename: true }) };
  } },
  { name: "webdav", async create(context: TestContext): Promise<AdapterFixture> {
    return loopbackDav(context);
  } },
] as const;
