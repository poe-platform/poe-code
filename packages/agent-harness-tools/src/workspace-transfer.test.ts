import { resolveFusePath, readFuseFile, writeFuseFile, symlinkFusePath, mkdirFusePath, removeFusePath } from "@poe-platform/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import type { FuseFileSystem, FuseInode } from "@poe-platform/safe-fs/contracts";
import { posixPath } from "@poe-platform/safe-fs/contracts";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import {
  downloadWorkspace,
  uploadWorkspace,
  type WorkspaceTransferEnv
} from "./workspace-transfer.js";

type TransferEnv = WorkspaceTransferEnv & { fs: FuseFileSystem; remoteFs: FuseFileSystem };

async function createFs(files: Record<string, string | Uint8Array>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, value] of Object.entries(files)) {
    await mkdirFusePath(fs, posixPath.dirname(name), { recursive: true });
    await writeFuseFile(fs, name, typeof value === "string" ? new TextEncoder().encode(value) : value);
  }
  return fs;
}

async function createEnv(files: Record<string, string | Uint8Array>): Promise<TransferEnv> {
  return {
    cwd: "/repo", uploadDir: "/upload", workspaceDir: "/workspace",
    fs: await createFs(files), remoteFs: await createFs({})
  };
}

async function readRemote(env: TransferEnv, relativePath: string): Promise<string> {
  return readFuseFile(env.remoteFs, `/workspace/${relativePath}`).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)) as Promise<string>;
}

async function expectNoRemote(env: TransferEnv, relativePath: string): Promise<void> {
  await expect(readRemote(env, relativePath)).rejects.toThrow();
}

describe("workspace transfer", () => {
  it("does not re-include files from gitignored directories unless the parent is unignored", async () => {
    const env = await createEnv({
      "/repo/.gitignore": "build/\n!build/keep.txt\n",
      "/repo/build/drop.txt": "drop",
      "/repo/build/keep.txt": "keep",
      "/repo/src/app.ts": "app"
    });

    const result = await uploadWorkspace(env, {});

    expect(result.files).toBe(2);
    await expectNoRemote(env, "build/drop.txt");
    await expectNoRemote(env, "build/keep.txt");
    await expect(readRemote(env, "src/app.ts")).resolves.toBe("app");
  });

  it("re-includes files from gitignored directories when the parent is unignored", async () => {
    const env = await createEnv({
      "/repo/.gitignore": "build/\n!build/\n!build/keep.txt\n",
      "/repo/build/drop.txt": "drop",
      "/repo/build/keep.txt": "keep",
      "/repo/src/app.ts": "app"
    });

    const result = await uploadWorkspace(env, {});

    expect(result.files).toBe(3);
    await expectNoRemote(env, "build/drop.txt");
    await expect(readRemote(env, "build/keep.txt")).resolves.toBe("keep");
  });

  it("keeps poe-code-ignore additive and never un-ignores gitignored files", async () => {
    const env = await createEnv({
      "/repo/.gitignore": "secret.txt\n",
      "/repo/.poe-code-ignore": "!secret.txt\nnotes.txt\n",
      "/repo/secret.txt": "secret",
      "/repo/notes.txt": "notes",
      "/repo/src/app.ts": "app"
    });

    const result = await uploadWorkspace(env, {});

    expect(result.files).toBe(3);
    await expectNoRemote(env, "secret.txt");
    await expectNoRemote(env, "notes.txt");
    await expect(readRemote(env, "src/app.ts")).resolves.toBe("app");
  });

  it("keeps poe-code-ignore additive even when it tries to unignore a nested gitignore include", async () => {
    const env = await createEnv({
      "/repo/.gitignore": "build/\n!build/keep.txt\n",
      "/repo/.poe-code-ignore": "build/\n!build/keep.txt\n",
      "/repo/build/keep.txt": "keep",
      "/repo/src/app.ts": "app"
    });

    const result = await uploadWorkspace(env, {});

    expect(result.files).toBe(3);
    await expectNoRemote(env, "build/keep.txt");
    await expect(readRemote(env, "src/app.ts")).resolves.toBe("app");
  });

  it("treats leading slash ignore patterns as cwd-anchored", async () => {
    const env = await createEnv({
      "/repo/.gitignore": "/root-only.txt\n",
      "/repo/root-only.txt": "drop",
      "/repo/nested/root-only.txt": "keep"
    });

    await uploadWorkspace(env, {});

    await expectNoRemote(env, "root-only.txt");
    await expect(readRemote(env, "nested/root-only.txt")).resolves.toBe("keep");
  });

  it("honors escaped leading comment markers in gitignore patterns", async () => {
    const env = await createEnv({
      "/repo/.gitignore": "\\#credentials\n",
      "/repo/#credentials": "secret",
      "/repo/app.ts": "app"
    });

    await uploadWorkspace(env, {});

    await expectNoRemote(env, "#credentials");
    await expect(readRemote(env, "app.ts")).resolves.toBe("app");
  });

  it("preserves meaningful leading spaces in gitignore patterns", async () => {
    const env = await createEnv({
      "/repo/.gitignore": " secret.txt\n",
      "/repo/ secret.txt": "drop",
      "/repo/secret.txt": "keep"
    });

    await uploadWorkspace(env, {});

    await expectNoRemote(env, " secret.txt");
    await expect(readRemote(env, "secret.txt")).resolves.toBe("keep");
  });

  it("matches globstar gitignore rules across nested directories", async () => {
    const env = await createEnv({
      "/repo/.gitignore": "**/.env\n",
      "/repo/packages/app/config/.env": "secret",
      "/repo/packages/app/config/app.ts": "app"
    });

    await uploadWorkspace(env, {});

    await expectNoRemote(env, "packages/app/config/.env");
    await expect(readRemote(env, "packages/app/config/app.ts")).resolves.toBe("app");
  });

  it("applies nested gitignore rules within their containing directory", async () => {
    const env = await createEnv({
      "/repo/packages/app/.gitignore": ".env\n",
      "/repo/packages/app/.env": "secret",
      "/repo/packages/other/.env": "keep"
    });

    await uploadWorkspace(env, {});

    await expectNoRemote(env, "packages/app/.env");
    await expect(readRemote(env, "packages/other/.env")).resolves.toBe("keep");
  });

  it("skips oversize files and prints one warning per skip", async () => {
    const warn = vi.fn();
    const env = await createEnv({
      "/repo/small.txt": "small",
      "/repo/large.bin": Buffer.alloc(20)
    });

    const result = await uploadWorkspace(env, {
      uploadMaxFileMb: 0.00001,
      warn
    });

    expect(result).toEqual({
      files: 1,
      bytes: 5,
      skipped: [{ path: "large.bin", bytes: 20, reason: "max_size" }]
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("Skipping large.bin: 20 bytes exceeds upload_max_file_mb.");
    await expectNoRemote(env, "large.bin");
  });

  it("checks the bytes read for upload against the size limit", async () => {
    const baseFs = await createFs({ "/repo/growing.bin": "small" });

    const growing = await resolveFusePath(baseFs, "/repo/growing.bin");
    onTestFinished(growing.forget);
    let didGrow = false;
    const env: TransferEnv = {
      cwd: "/repo",
      uploadDir: "/upload",
      workspaceDir: "/workspace",
      fs: {
        ...baseFs,
        async openSnapshot(ino, options) {
          if (ino === growing.ino && !didGrow) {
            didGrow = true;
            // Grow after enumeration, before the immutable content snapshot is acquired.
            await writeFuseFile(baseFs, "/repo/growing.bin", Buffer.alloc(20));
          }
          return baseFs.openSnapshot(ino, options);
        }
      } satisfies FuseFileSystem,
      remoteFs: await createFs({})
    };

    const result = await uploadWorkspace(env, { uploadMaxFileMb: 0.00001, warn: vi.fn() });

    expect(didGrow).toBe(true);
    expect(result).toEqual({
      files: 0,
      bytes: 0,
      skipped: [{ path: "growing.bin", bytes: 20, reason: "max_size" }]
    });
    await expectNoRemote(env, "growing.bin");
  });

  it("does not read gitignored file content during upload", async () => {
    const baseFs = await createFs({
      "/repo/.gitignore": "secret.txt\n",
      "/repo/secret.txt": "secret",
      "/repo/app.ts": "app"
    });

    const secret = await resolveFusePath(baseFs, "/repo/secret.txt");
    onTestFinished(secret.forget);
    const env: TransferEnv = {
      cwd: "/repo",
      uploadDir: "/upload",
      workspaceDir: "/workspace",
      fs: {
        ...baseFs,
        async read(ino, handle, offset, length, options) {
          if (ino === secret.ino) throw new Error("ignored content should not be read");
          return baseFs.read(ino, handle, offset, length, options);
        }
      } satisfies FuseFileSystem,
      remoteFs: await createFs({})
    };

    await expect(uploadWorkspace(env, {})).resolves.toMatchObject({ files: 2 });
    await expect(readRemote(env, "app.ts")).resolves.toBe("app");
    await expectNoRemote(env, "secret.txt");
  });

  it("applies runner workspace excludes", async () => {
    const env = await createEnv({
      "/repo/src/app.ts": "app",
      "/repo/dist/app.js": "built"
    });

    const result = await uploadWorkspace(env, {
      runner: {
        upload_max_file_mb: 100,
        workspace: { exclude: ["dist"] }
      }
    });

    expect(result.files).toBe(1);
    await expect(readRemote(env, "src/app.ts")).resolves.toBe("app");
    await expectNoRemote(env, "dist/app.js");
  });

  it("writes a tar archive under uploadDir", async () => {
    const env = await createEnv({
      "/repo/src/app.ts": "app"
    });

    await uploadWorkspace(env, {});

    const tar = await readFuseFile(env.remoteFs, "/upload/workspace.tar");
    expect(new TextDecoder().decode(tar.subarray(0, "src/app.ts".length))).toBe("src/app.ts");
    expect(new TextDecoder().decode(tar.subarray(512, 515))).toBe("app");
  });

  it("stores long tar paths using the USTAR prefix field", async () => {
    const longPath = `${"segment/".repeat(13)}file.txt`;
    const env = await createEnv({ [`/repo/${longPath}`]: "content" });

    await uploadWorkspace(env, {});

    const tar = await readFuseFile(env.remoteFs, "/upload/workspace.tar");
    const name = new TextDecoder().decode(tar.subarray(0, 100)).replaceAll("\0", "");
    const prefix = new TextDecoder().decode(tar.subarray(345, 500)).replaceAll("\0", "");
    expect(`${prefix}/${name}`).toBe(longPath);
  });

  it("downloads remote changes over unchanged local files", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.remoteFs, "/workspace/app.ts", new TextEncoder().encode("remote"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result).toEqual({
      files: 1,
      bytes: 6,
      conflicts: []
    });
    await expect(readFuseFile(env.fs, "/repo/app.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("remote");
  });

  it("downloads new remote files when no local file exists", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.remoteFs, "/workspace/new.ts", new TextEncoder().encode("new"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result.conflicts).toEqual([]);
    await expect(readFuseFile(env.fs, "/repo/new.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("new");
  });

  it("does not write downloads through a preexisting temp symlink", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base",
      "/outside/target.txt": "keep"
    });
    await uploadWorkspace(env, {});
    await symlinkFusePath(env.fs, "/outside/target.txt", "/repo/out.txt.download-tmp");
    await writeFuseFile(env.remoteFs, "/workspace/out.txt", new TextEncoder().encode("remote"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result.conflicts).toEqual([]);
    await expect(readFuseFile(env.fs, "/repo/out.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("remote");
    await expect(readFuseFile(env.fs, "/outside/target.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("keep");
  });

  it("rejects remote workspace symlinks during download", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await mkdirFusePath(env.remoteFs, "/outside", { recursive: true });
    await writeFuseFile(env.remoteFs, "/outside/secret.txt", new TextEncoder().encode("secret"));
    await symlinkFusePath(env.remoteFs, "/outside", "/workspace/leak");

    await expect(downloadWorkspace(env, { conflictPolicy: "overwrite" })).rejects.toThrow(
      "Workspace download must not follow symbolic links."
    );
    await expect(readFuseFile(env.fs, "/repo/leak/secret.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toThrow();
  });

  it("conflicts when remote adds a path that local also created after upload", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.fs, "/repo/new.ts", new TextEncoder().encode("local-new"));
    await writeFuseFile(env.remoteFs, "/workspace/new.ts", new TextEncoder().encode("remote-new"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result.conflicts).toEqual([{ path: "new.ts", reason: "local_modified" }]);
    await expect(readFuseFile(env.fs, "/repo/new.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("local-new");
  });

  it("does not conflict when remote adds a path with the same content local also created", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.fs, "/repo/new.ts", new TextEncoder().encode("same"));
    await writeFuseFile(env.remoteFs, "/workspace/new.ts", new TextEncoder().encode("same"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result.conflicts).toEqual([]);
    await expect(readFuseFile(env.fs, "/repo/new.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("same");
  });

  it("refuses conflicting downloads and lists affected files", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base",
      "/repo/clean.ts": "base"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.fs, "/repo/app.ts", new TextEncoder().encode("local"));
    await writeFuseFile(env.remoteFs, "/workspace/app.ts", new TextEncoder().encode("remote"));
    await writeFuseFile(env.remoteFs, "/workspace/clean.ts", new TextEncoder().encode("remote-clean"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result).toEqual({
      files: 1,
      bytes: 12,
      conflicts: [{ path: "app.ts", reason: "local_modified" }]
    });
    await expect(readFuseFile(env.fs, "/repo/app.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("local");
    await expect(readFuseFile(env.fs, "/repo/clean.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("remote-clean");
  });

  it("refuses downloads over local files excluded from upload", async () => {
    const env = await createEnv({
      "/repo/.gitignore": ".env\n",
      "/repo/.env": "LOCAL_SECRET=keep\n"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.remoteFs, "/workspace/.env", new TextEncoder().encode("LOCAL_SECRET=remote\n"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result.conflicts).toEqual([{ path: ".env", reason: "local_modified" }]);
    await expect(readFuseFile(env.fs, "/repo/.env").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("LOCAL_SECRET=keep\n");
  });

  it("preserves an existing local file when a replacement download write fails", async () => {
    const backingLocal = await createFs({ "/repo/app.ts": "base content" });
    const remoteFs = await createFs({ "/workspace/app.ts": "remote content" });
    const paths = new Map<FuseInode, string>();
    const env: TransferEnv = {
      cwd: "/repo",
      uploadDir: "/upload",
      workspaceDir: "/workspace",
      fs: {
        ...backingLocal,
        async create(parent, name, options) {
          const directory = new TextDecoder().decode((await backingLocal.getpath!(parent)).bytes());
          const target = (directory === "/" ? "" : directory) + "/" + new TextDecoder().decode(name);
          const entry = await backingLocal.create!(parent, name, options);
          paths.set(entry.ino, target);
          return entry;
        },
        async write(ino, handle, offset, data, options) {
          const filePath = paths.get(ino) ?? "";
          if (filePath.endsWith(".download-tmp")) {
            await backingLocal.write!(ino, handle, offset, data.subarray(0, 3), options);
            throw new Error("disk full");
          }
          return backingLocal.write!(ino, handle, offset, data, options);
        }
      } satisfies FuseFileSystem,
      remoteFs
    };

    await expect(downloadWorkspace(env, { conflictPolicy: "overwrite" })).rejects.toThrow(
      "disk full"
    );
    await expect(readFuseFile(backingLocal, "/repo/app.ts").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("base content");
  });

  it("preserves the prior remote workspace when replacement upload fails", async () => {
    const backingRemote = await createFs({
      "/workspace/app.ts": "stable remote",
      "/workspace/keep.ts": "keep"
    });
    const paths = new Map<FuseInode, string>();
    const env: TransferEnv = {
      cwd: "/repo",
      uploadDir: "/upload",
      workspaceDir: "/workspace",
      fs: await createFs({ "/repo/app.ts": "fresh remote" }),
      remoteFs: {
        ...backingRemote,
        async create(parent, name, options) {
          const directory = new TextDecoder().decode((await backingRemote.getpath!(parent)).bytes());
          const target = (directory === "/" ? "" : directory) + "/" + new TextDecoder().decode(name);
          const entry = await backingRemote.create!(parent, name, options);
          paths.set(entry.ino, target);
          return entry;
        },
        async write(ino, handle, offset, data, options) {
          const filePath = paths.get(ino) ?? "";
          if (filePath.includes(".upload-tmp") && filePath.endsWith("/app.ts")) {
            await backingRemote.write!(ino, handle, offset, data.subarray(0, 5), options);
            throw new Error("remote disk full");
          }
          return backingRemote.write!(ino, handle, offset, data, options);
        }
      } satisfies FuseFileSystem
    };

    await expect(uploadWorkspace(env, {})).rejects.toThrow("remote disk full");
    await expect(readFuseFile(backingRemote, "/workspace/app.ts").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe(
      "stable remote"
    );
    await expect(readFuseFile(backingRemote, "/workspace/keep.ts").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("keep");
  });

  it("refuses to delete locally modified files removed remotely", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.fs, "/repo/app.ts", new TextEncoder().encode("local"));
    await removeFusePath(env.remoteFs, "/workspace/app.ts", { force: true });

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result).toEqual({
      files: 0,
      bytes: 0,
      conflicts: [{ path: "app.ts", reason: "local_modified" }]
    });
    await expect(readFuseFile(env.fs, "/repo/app.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("local");
  });

  it("removes unchanged local files deleted remotely", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await removeFusePath(env.remoteFs, "/workspace/app.ts", { force: true });

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result).toEqual({
      files: 0,
      bytes: 0,
      conflicts: []
    });
    await expect(readFuseFile(env.fs, "/repo/app.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toThrow();
  });

  it("uses upload-time hashes for files skipped during upload", async () => {
    const env = await createEnv({
      "/repo/large.bin": Buffer.alloc(20, "a")
    });
    await uploadWorkspace(env, {
      uploadMaxFileMb: 0.00001,
      warn: vi.fn()
    });
    await writeFuseFile(env.fs, "/repo/large.bin", Buffer.alloc(20, "b"));
    await writeFuseFile(env.remoteFs, "/workspace/large.bin", Buffer.alloc(20, "c"));

    const result = await downloadWorkspace(env, { conflictPolicy: "refuse" });

    expect(result.conflicts).toEqual([{ path: "large.bin", reason: "local_modified" }]);
    await expect(readFuseFile(env.fs, "/repo/large.bin")).resolves.toEqual(new Uint8Array(Buffer.alloc(20, "b")));
  });

  it("overwrites conflicting downloads when requested", async () => {
    const env = await createEnv({
      "/repo/app.ts": "base"
    });
    await uploadWorkspace(env, {});
    await writeFuseFile(env.fs, "/repo/app.ts", new TextEncoder().encode("local"));
    await writeFuseFile(env.remoteFs, "/workspace/app.ts", new TextEncoder().encode("remote"));

    const result = await downloadWorkspace(env, { conflictPolicy: "overwrite" });

    expect(result).toEqual({
      files: 1,
      bytes: 6,
      conflicts: []
    });
    await expect(readFuseFile(env.fs, "/repo/app.ts").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("remote");
  });

  it("rejects downloads through a symlinked local parent before writing externally", async () => {
    const env = await createEnv({
      "/repo/linked/old.txt": "base",
      "/outside/keep.txt": "keep"
    });
    await uploadWorkspace(env, {});
    await removeFusePath(env.fs, "/repo/linked", { recursive: true, force: true });
    await symlinkFusePath(env.fs, "/outside", "/repo/linked");
    await writeFuseFile(env.remoteFs, "/workspace/linked/new.txt", new TextEncoder().encode("remote"));

    await expect(downloadWorkspace(env, { conflictPolicy: "overwrite" })).rejects.toThrow(
      "Workspace download must remain inside the local workspace."
    );
    await expect(readFuseFile(env.fs, "/outside/new.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toThrow();
    await expect(readFuseFile(env.fs, "/outside/keep.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("keep");
  });

  it("rejects downloads through a symlinked local parent before deleting externally", async () => {
    const env = await createEnv({
      "/repo/linked/old.txt": "base",
      "/outside/old.txt": "external"
    });
    await uploadWorkspace(env, {});
    await removeFusePath(env.remoteFs, "/workspace/linked/old.txt", { force: true });
    await removeFusePath(env.fs, "/repo/linked", { recursive: true, force: true });
    await symlinkFusePath(env.fs, "/outside", "/repo/linked");

    await expect(downloadWorkspace(env, { conflictPolicy: "overwrite" })).rejects.toThrow(
      "Workspace download must remain inside the local workspace."
    );
    await expect(readFuseFile(env.fs, "/outside/old.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("external");
  });
});
