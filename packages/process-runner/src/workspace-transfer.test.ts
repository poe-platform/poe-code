import { mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import { downloadWorkspace, uploadWorkspace } from "./workspace-transfer.js";
import type { FuseFileSystem, FuseInode } from "@poe-platform/safe-fs/contracts";

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

function createMemFs() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  return { fs };
}

describe("uploadWorkspace", () => {
  it.each([
    { directory: ".git/objects", options: {} },
    { directory: "nested/.git/objects", options: {} },
    { directory: "cache/objects", options: { workspaceExclude: ["/cache/"] } },
    { directory: "nested/cache/objects", options: { runner: { workspace: { exclude: ["cache"] } } } },
    { directory: "nested/cache-build/objects", options: {}, ignore: "cache-*/\n" }
  ])("prunes excluded descendants before provider calls: $directory", async ({ directory, options, ignore }) => {
    const { fs } = createMemFs();
    const { fs: remoteFs } = createMemFs();
    await mkdirFusePath(fs, `/repo/${directory}`, { recursive: true });
    await writeFuseFile(fs, "/repo/app.txt", new TextEncoder().encode("x"));
    if (ignore) await writeFuseFile(fs, "/repo/.poe-code-ignore", new TextEncoder().encode(ignore));
    const lookup = vi.spyOn(fs, "lookup");
    const getattr = vi.spyOn(fs, "getattr");
    const forget = vi.spyOn(fs, "forget");
    const env = { cwd: "/repo", uploadDir: "/upload", fs, remoteFs };
    const baseline = await uploadWorkspace(env, options);
    const calls = [lookup.mock.calls.length, getattr.mock.calls.length, forget.mock.calls.length];
    const archive = await readFuseFile(remoteFs, "/upload/workspace.tar");
    for (let index = 0; index < 1000; index++) {
      await writeFuseFile(fs, `/repo/${directory}/${index}`, new Uint8Array([120]));
    }
    // Nested Git rules cannot override unconditional exclusions.
    await writeFuseFile(fs, `/repo/${directory}/.gitignore`, new TextEncoder().encode("!*\n"));
    lookup.mockClear();
    getattr.mockClear();
    forget.mockClear();
    expect(await uploadWorkspace(env, options)).toEqual(baseline);
    expect(await readFuseFile(remoteFs, "/upload/workspace.tar")).toEqual(archive);
    expect([lookup.mock.calls.length, getattr.mock.calls.length, forget.mock.calls.length]).toEqual(calls);
  });

  it("preserves descendants when an anchored exclusion matches only the directory path", async () => {
    const { fs } = createMemFs();
    const { fs: remoteFs } = createMemFs();
    await mkdirFusePath(fs, "/repo/cache", { recursive: true });
    await writeFuseFile(fs, "/repo/cache/keep.txt", new Uint8Array([120]));
    expect(await uploadWorkspace({ cwd: "/repo", uploadDir: "/upload", fs, remoteFs }, {
      workspaceExclude: ["/cache"]
    })).toEqual({ files: 1, bytes: 1, skipped: [] });
  });

  it("rejects non-positive and non-finite upload size limits before reading workspace files", async () => {
    for (const uploadMaxFileMb of [-1, 0, Number.POSITIVE_INFINITY]) {
      const { fs } = createMemFs();
      const { fs: remoteFs } = createMemFs();
      await mkdirFusePath(fs, "/repo", { recursive: true });
      await writeFuseFile(fs, "/repo/app.ts", new TextEncoder().encode("app"));
      const warn = vi.fn();

      await expect(
        uploadWorkspace(
          { cwd: "/repo", uploadDir: "/upload", workspaceDir: "/workspace", fs, remoteFs },
          { uploadMaxFileMb, warn }
        )
      ).rejects.toThrow(/upload_max_file_mb/i);
      expect(warn).not.toHaveBeenCalled();
    }
  });

  it("excludes git metadata by default", async () => {
    const { fs } = createMemFs();
    const { fs: remoteFs } = createMemFs();
    await mkdirFusePath(fs, "/repo/.git", { recursive: true });
    await writeFuseFile(fs, "/repo/.git/config", new TextEncoder().encode("[core]\nrepositoryformatversion = 0\n"));
    await writeFuseFile(fs, "/repo/README.md", new TextEncoder().encode("hello\n"));

    await expect(
      uploadWorkspace(
        { cwd: "/repo", uploadDir: "/upload", workspaceDir: "/workspace", fs, remoteFs },
        { warn: () => undefined }
      )
    ).resolves.toMatchObject({ files: 1, bytes: 6, skipped: [] });
    await expect(readFuseFile(remoteFs, "/workspace/README.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("hello\n");
    await expect(readFuseFile(remoteFs, "/workspace/.git/config").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("does not re-include files from gitignored directories unless the parent is unignored", async () => {
    const { fs } = createMemFs();
    const { fs: remoteFs } = createMemFs();
    await mkdirFusePath(fs, "/repo/build", { recursive: true });
    await writeFuseFile(fs, "/repo/.gitignore", new TextEncoder().encode("build/\n!build/keep.txt\n"));
    await writeFuseFile(fs, "/repo/build/keep.txt", new TextEncoder().encode("secret\n"));

    await expect(
      uploadWorkspace(
        { cwd: "/repo", uploadDir: "/upload", workspaceDir: "/workspace", fs, remoteFs },
        { warn: () => undefined }
      )
    ).resolves.toMatchObject({ files: 1, bytes: 23, skipped: [] });
    await expect(readFuseFile(remoteFs, "/workspace/.gitignore").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "build/\n!build/keep.txt\n"
    );
    await expect(readFuseFile(remoteFs, "/workspace/build/keep.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("re-includes only explicitly unignored files when a gitignored parent is unignored", async () => {
    const { fs } = createMemFs();
    const { fs: remoteFs } = createMemFs();
    await mkdirFusePath(fs, "/repo/build", { recursive: true });
    await writeFuseFile(fs, "/repo/.gitignore", new TextEncoder().encode("build/\n!build/\n!build/keep.txt\n"));
    await writeFuseFile(fs, "/repo/build/drop.txt", new TextEncoder().encode("drop\n"));
    await writeFuseFile(fs, "/repo/build/keep.txt", new TextEncoder().encode("keep\n"));

    await expect(
      uploadWorkspace(
        { cwd: "/repo", uploadDir: "/upload", workspaceDir: "/workspace", fs, remoteFs },
        { warn: () => undefined }
      )
    ).resolves.toMatchObject({ files: 2, bytes: 36, skipped: [] });
    await expect(readFuseFile(remoteFs, "/workspace/.gitignore").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "build/\n!build/\n!build/keep.txt\n"
    );
    await expect(readFuseFile(remoteFs, "/workspace/build/keep.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("keep\n");
    await expect(readFuseFile(remoteFs, "/workspace/build/drop.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
});

describe("downloadWorkspace", () => {
  it("does not treat inherited not-found codes as missing remote workspace directories", async () => {
    const { fs: localFs } = createMemFs();
    const { fs: baseRemoteFs } = createMemFs();
    const remoteFs = {
      ...baseRemoteFs,
      lookup: async () => { throw new Error("remote workspace read denied"); }
    } satisfies FuseFileSystem;

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(
        downloadWorkspace(
          {
            cwd: "/repo",
            uploadDir: "/upload",
            workspaceDir: "/workspace",
            fs: localFs,
            remoteFs
          },
          { conflictPolicy: "overwrite" }
        )
      ).rejects.toThrow("remote workspace read denied");
    });
  });

  it("removes partial temporary files when download write errors only inherit existing-path codes", async () => {
    const { fs: baseLocalFs } = createMemFs();
    const { fs: remoteFs } = createMemFs();
    await mkdirFusePath(remoteFs, "/workspace", { recursive: true });
    await writeFuseFile(remoteFs, "/workspace/page.txt", new TextEncoder().encode("remote\n"));

    let temporaryPath: string | undefined;
    let temporary: FuseInode | undefined;
    const localFs: FuseFileSystem = {
      ...baseLocalFs,
      async create(parent, name, options) {
        const directory = new TextDecoder().decode((await baseLocalFs.getpath!(parent)).bytes());
        const target = (directory === "/" ? "" : directory) + "/" + new TextDecoder().decode(name);
        const entry = await baseLocalFs.create!(parent, name, options);
        if (temporaryPath === undefined && target.startsWith("/repo/page.txt.") && target.endsWith(".download-tmp")) {
          temporaryPath = target;
          temporary = entry.ino;
        }
        return entry;
      },
      async write(ino, handle, offset, data, options) {
        if (ino === temporary) {
          await baseLocalFs.write!(ino, handle, offset, new TextEncoder().encode("partial\n"), options);
          throw new Error("download temp denied");
        }
        return baseLocalFs.write!(ino, handle, offset, data, options);
      }
    };

    await withObjectPrototypeProperties({ code: "EEXIST" }, async () => {
      await expect(
        downloadWorkspace(
          {
            cwd: "/repo",
            uploadDir: "/upload",
            workspaceDir: "/workspace",
            fs: localFs,
            remoteFs
          },
          { conflictPolicy: "overwrite" }
        )
      ).rejects.toThrow("download temp denied");
    });

    expect(temporaryPath).toBeDefined();
    await expect(readFuseFile(baseLocalFs, temporaryPath as string).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
});
