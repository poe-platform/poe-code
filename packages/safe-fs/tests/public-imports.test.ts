import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import * as shared from "@poe-code/safe-fs";
import * as core from "@poe-code/safe-fs/core";
import * as contracts from "@poe-code/safe-fs/contracts";
import * as memory from "@poe-code/safe-fs/fs/memory";
import * as real from "@poe-code/safe-fs/fs/real";
import * as s3 from "@poe-code/safe-fs/fs/s3";
import * as http from "@poe-code/safe-fs/fs/s3/http";
import * as github from "@poe-code/safe-fs/fs/github";
import * as webdav from "@poe-code/safe-fs/fs/webdav";
import * as readonly from "@poe-code/safe-fs/fs/readonly";
import * as mount from "@poe-code/safe-fs/fs/mount";
import * as overlay from "@poe-code/safe-fs/fs/overlay";
import * as bridge from "@poe-code/safe-fs/node";

const manifest: { dependencies?: Record<string, string> } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
);

describe("public package boundary", () => {
  it("preserves the complete memory API through root and portable entries", () => {
    for (const name of Object.keys(memory)) {
      expect(Reflect.get(shared, name), `root ${name}`).toBe(Reflect.get(memory, name));
      expect(Reflect.get(core, name), `core ${name}`).toBe(Reflect.get(memory, name));
    }
  });

  it("is a private ESM extraction using shared portable XML and signing libraries", () => {
    expect(manifest).toMatchObject({
      name: "@poe-code/safe-fs",
      private: true,
      type: "module"
    });
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(["@poe-code/xml-ast", "@noble/hashes"]);
  });

  it.each([
    [contracts, "FsError"],
    [contracts, "isFsError"],
    [memory, "createMemoryFuseFileSystem"],
    [memory, "createReadOnlyMemoryFuseFileSystem"],
    [real, "openRealFuseFileSystem"],
    [s3, "createS3FuseFileSystem"],
    [s3, "S3RenameError"],
    [s3, "S3ServiceError"],
    [s3, "MockS3Client"],
    [s3, "createS3Transport"],
    [http, "createS3HttpTransport"],
    [webdav, "createWebDavFuseFileSystem"],
    [github, "openGithubFuseFileSystem"],
    [github, "openGithubNamespaceFuseFileSystem"],
    [readonly, "createReadOnlyFuseFileSystem"],
    [mount, "createMountFuseFileSystem"],
    [overlay, "createOverlayFuseFileSystem"],
    [bridge, "createNodeFsBridge"]
  ] as const)("keeps root and subpath identities identical: %s / %s", (entry, name) => {
    expect(Reflect.get(shared, name)).toBeTypeOf("function");
    expect(Reflect.get(entry, name)).toBe(Reflect.get(shared, name));
  });

  it("does not export shell or interpreter integration", () => {
    for (const name of [
      "Shell",
      "createShell",
      "makeSafeJsFsModule",
      "safejs",
      "createBytePipe",
      "registerEntryAuthority"
    ]) {
      expect(shared).not.toHaveProperty(name);
    }
  });

  it("exposes only native filesystem authority and lifecycle APIs", () => {
    for (const entry of [shared, core]) {
      for (const name of ["MemoryFileSystem", "RealFileSystem", "S3FileSystem", "WebDavFileSystem",
        "MountFileSystem", "ReadOnlyFileSystem", "OverlayFileSystem", "ObjectAuthority",
        "createHostFileSystem", "scopeFileSystem", "retainFileSystemCleanup", "openFileDescriptor", "compareIdentity", "compareFileVersion"]) {
        expect(entry).not.toHaveProperty(name);
      }
    }
  });

  it("retains FsError identity through conversion and adapters", async () => {
    const filesystem = memory.createMemoryFuseFileSystem();
    const error = await shared.statFusePath(filesystem, "/missing").catch((failure: unknown) => failure);
    await filesystem.destroy();
    expect(error).toBeInstanceOf(shared.FsError);
    expect(contracts.isFsError(error, "ENOENT")).toBe(true);
    expect(shared.toFsError(error)).toBe(error);
    expect(
      new shared.S3RenameError("/from", "/to", "copy", [], [], new shared.FsError("EIO"))
    ).toBeInstanceOf(contracts.FsError);
  });
});
