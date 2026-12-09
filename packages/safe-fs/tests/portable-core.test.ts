import { describe, expect, it } from "vitest";
import * as root from "@poe-code/safe-fs";
import * as core from "../src/core.js";
import * as host from "../src/node-host.js";
import { platform } from "../src/platform/node.js";
import { ownedResponseIdentifier, registerOwnedResourceResponse } from "../src/fs/webdav/resource-id.js";

describe("selected Node core graph", () => {
  it("shares constructors, errors and backing registries across all entry facades", async () => {
    for (const name of ["FsError", "createMemoryFuseFileSystem", "createReadOnlyFuseFileSystem", "createMountFuseFileSystem", "createOverlayFuseFileSystem", "createWebDavFuseFileSystem", "createS3HttpTransport"] as const) {
      expect(core[name]).toBe(root[name]);
      expect(host[name]).toBe(root[name]);
    }
    const memory = core.createMemoryFuseFileSystem();
    const readonly = root.createReadOnlyFuseFileSystem(memory);
    const mounted = host.createMountFuseFileSystem([{ path: "/", core: readonly, readOnly: false }]);
    try {
      await core.writeFuseFile(memory, "/file", new Uint8Array([1]));
      const direct = await root.resolveFusePath(memory, "/file"), wrapped = await host.resolveFusePath(mounted, "/file");
      try { expect(await core.compareFuseInodes(mounted, wrapped.ino, memory, direct.ino, {})).toBe(true); }
      finally { await direct.forget(); await wrapped.forget(); }
      await expect(core.statFusePath(memory, "/absent")).rejects.toBeInstanceOf(root.FsError);
      expect(core.isFsError({ code: "ENOENT" })).toBe(false);
    } finally { await mounted.destroy(); await readonly.destroy(); await memory.destroy(); }
  });

  it("keeps host-only backends out of core", () => {
    for (const name of ["openRealFuseFileSystem", "createNodeFsBridge", "createNodeFileSystemAdapterRegistry"]) {
      expect(core).not.toHaveProperty(name);
      expect(host).toHaveProperty(name);
    }
  });

  it("keeps selected policy operations immutable and native errno tables private", () => {
    expect(Object.isFrozen(platform)).toBe(true);
    for (const value of Object.values(platform)) {
      expect(value).not.toBeInstanceOf(Map);
      expect(value).not.toBeInstanceOf(WeakMap);
    }
    expect(Reflect.set(platform, "errno", () => 0)).toBe(false);
    expect(new core.FsError("ENOENT").errno).toBe(new root.FsError("ENOENT").errno);
    expect(typeof new core.FsError("ENOENT").errno).toBe("number");
  });

  it("keeps WebDAV response ownership private, immutable and bound to the admitted response", () => {
    for (const name of ["registerOwnedResourceResponse", "registerEntryAuthority", "recordS3Observation", "queryS3Head", "platform", "comparisonContext"]) expect(core).not.toHaveProperty(name);
    const response = new Response();
    const original = { storage: {}, resource: {}, identifier: "urn:proof:original" };
    const entries = new Map([["/file", original]]);
    registerOwnedResourceResponse(response, entries);
    entries.set("/file", { storage: {}, resource: {}, identifier: "urn:proof:forged" });
    expect(ownedResponseIdentifier(response, "/file")).toBe(original.identifier);
    expect(ownedResponseIdentifier(response, "/other")).toBeUndefined();
    expect(ownedResponseIdentifier(response.clone(), "/file")).toBeUndefined();
    expect(() => registerOwnedResourceResponse(response, entries)).toThrow(TypeError);
  });
});
