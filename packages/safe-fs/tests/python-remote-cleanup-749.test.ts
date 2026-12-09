import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, readFuseFile, statFusePath } from '../src/fs/fuse-runtime.js';
import { expect, it, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { PythonFileSystem } from "../src/python/index.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

const backends = [
  {
    name: "S3 with conditional per-object deletion",
    async create() {
      const transport = new MockS3Client({ buckets: ["cleanup-review"] });
      const fs = createS3FuseFileSystem({ transport, bucket: "cleanup-review", prefix: "owned" });
      await mkdirFusePath(fs, "/temporary");
      await writeFuseFile(fs, "/temporary/keep", new Uint8Array([1, 2]));
      await writeFuseFile(fs, "/outside", new Uint8Array([3]));
      expect(transport.capabilities.conditionalDelete).toBe(true);
      expect((await fs.getattr(fs.root)).conditionalRemoval).toBe(true);
      return {
        fs,
        assertNoDestructiveRequests() {
          expect(transport.requests.filter(request => request.operation === "deleteObject")).toEqual([]);
        },
      };
    },
  },
  {
    name: "WebDAV with an authoritative empty-directory binding",
    async create() {
      const transport = new MockDav();
      transport.files.set("/temporary", null);
      transport.files.set("/temporary/keep", new Uint8Array([1, 2]));
      transport.files.set("/outside", new Uint8Array([3]));
      const removeEmptyDirectory = vi.fn(async () => {
        throw new Error("empty-only authority must not be used for Python tree cleanup");
      });
      const fs = createWebDavFuseFileSystem({
        baseUrl: "https://example.invalid/dav/", fetch: transport.fetch,
        atomicEmptyDirectory: { namespaceUrl: "https://example.invalid/dav/", removeEmptyDirectory },
      });
      expect((await fs.getattr(fs.root)).conditionalRemoval).toBe(true);
      return {
        fs,
        assertNoDestructiveRequests() {
          expect(removeEmptyDirectory).not.toHaveBeenCalled();
          expect(transport.requests.filter(request => request.init.method === "DELETE"
            || request.init.method === "MOVE" || request.init.method === "LOCK")).toEqual([]);
        },
      };
    },
  },
];

for (const backend of backends) {
  for (const composition of ["bare", "scope", "mounted-policy-wrappers"] as const) {
    it(`#749 ${backend.name} refuses authoritative Python tree cleanup through ${composition}`, async () => {
      const host = await backend.create();
      let fs: FuseFileSystem = host.fs;
      let path = "/temporary";
      if (composition === "mounted-policy-wrappers") {
        const root = createMemoryFuseFileSystem();
        expect((await root.getattr(root.root)).treeRemoval).toBe(true);
        fs = createDeviceFuseFileSystem(createMountFuseFileSystem([
          { path: "/", core: root, readOnly: false },
          { path: "/remote", core: scopeFuseFileSystem(createQuotaFuseFileSystem(fs, { maxBytes: 1024 }), () => {}, new AbortController().signal), readOnly: false },
        ]));
        path = "/remote/temporary";
      }
      const core=composition === "scope" ? scopeFuseFileSystem(fs,()=>{},new AbortController().signal):fs;
      const service = new PythonFileSystem(core, { cwd: "/" });
      try {
        // Ordinary recursive removal can walk these directories, but it cannot
        // supply the atomic identity guard required by Python cleanup.
        expect(typeof host.fs.rmdir).toBe("function");
        expect((await statFusePath(host.fs, "/temporary")).treeRemoval).toBe(false);
        await expect(service.dispatch({ op: "rmtreeSupported", args: [path] })).resolves.toBe(false);
        await expect(service.dispatch({ op: "rmtree", args: [path] })).rejects.toMatchObject({ code: "ENOTSUP" });
        host.assertNoDestructiveRequests();
        expect(await readFuseFile(host.fs, "/temporary/keep")).toEqual(new Uint8Array([1, 2]));
        expect(await readFuseFile(host.fs, "/outside")).toEqual(new Uint8Array([3]));
      } finally { await service.close(); await core.destroy(); }
    });
  }
}
