import assert from "node:assert/strict";
import { FsError } from "../src/contracts/errors.js";
import { beforeEach, test, vi } from "vitest";
import { vol } from "memfs";
import type { ConditionalMutationBinding } from "../src/fs/memory/index.js";
import type { RemoveOptions } from "../src/contracts/filesystem.js";
import { createMemoryFileSystem } from "../src/fs/memory/index.js";
import { createMountFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFileSystem } from "../src/fs/overlay/index.js";
import { withFileSystemQuota } from "../src/fs/quota/index.js";
import { RealFileSystem } from "../src/fs/real/index.js";
import type { FileSystem, FsOptions } from "../src/contracts/filesystem.js";
import { Shell } from "../../safe-bash/src/shell/shell.js";
import { filesystemCommands } from "../../safe-bash/src/commands/filesystem.js";
import { CommandRegistry } from "../../safe-bash/src/contracts/index.js";

vi.mock("node:fs/promises", async () => (await import("memfs")).fs.promises);
vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return { ...actual, ...(await import("memfs")).fs };
});
beforeEach(() => { vol.reset(); vol.mkdirSync("/root"); });

const kinds = ["real", "overlay", "quota", "identityless"] as const;
async function fixture(kind: typeof kinds[number]) {
  const base = kind === "real" ? new RealFileSystem("/root") : createMemoryFileSystem();
  await base.mkdir("/folder");
  await base.mkdir("/empty");
  for (const path of ["/folder/file", "/file", "/untouched"]) await base.writeFile(path, new Uint8Array([1]));
  let backend: FileSystem = base;
  if (kind === "overlay") backend = createOverlayFileSystem({ lower: base, upper: createMemoryFileSystem() });
  if (kind === "quota") backend = withFileSystemQuota(base, { maxBytes: 1024 });
  if (kind === "identityless") backend = new Proxy(base, { get(target, key) {
    if (key === "fuse") return undefined;
    if (key === "capabilities") return { ...target.capabilities,
      synchronousDirectoryValidation: false, atomicEntryRemoval: false, atomicTreeRemoval: false };
    if (key === "lstat" || key === "stat") return async (path: string, options?: FsOptions) => {
      const result = { ...await target[key](path, options) };
      for (const field of ["identityScope", "ino", "dev", "opaqueIdentity", "opaqueVersion"] as const) delete result[field];
      return result;
    };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const mounted = createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/org": backend } });
  return { backend, mounted };
}

for (const kind of kinds) {
  for (const [command, path] of [["rm file", "/file"], ["rm -f file", "/file"], ["rm -r file", "/file"],
    ["rm -r folder", "/folder"], ["rm -rf folder", "/folder"],
    ["rm -ri folder", "/folder"], ["rm -d empty", "/empty"]] as const) {
    test(`ordinary ${command} works on mounted ${kind}`, async () => {
      const { backend, mounted } = await fixture(kind);
      const shell = new Shell({ fs: mounted, cwd: "/org", commands: new CommandRegistry(filesystemCommands()) });
      try {
        const result = await shell.exec(command, { stdin: "y\ny\ny\n" });
        assert.equal(result.exitCode, 0, result.stderr);
        await assert.rejects(backend.lstat(path), { code: "ENOENT" });
        assert.deepEqual(await backend.readFile("/untouched"), new Uint8Array([1]));
      } finally { await shell.dispose(); }
    });
  }
  test(`explicit conditional removal stays fail-closed on mounted ${kind}`, async () => {
    const { backend, mounted } = await fixture(kind);
    const expected = await mounted.lstat("/org/file");
    const ancestors = await Promise.all(["/", "/org"].map(async path => ({ path, stat: await mounted.lstat(path) })));
    await assert.rejects(mounted.rm("/org/file", { expected, parent: ancestors[1]!.stat, ancestors }), { code: "ENOTSUP" });
    assert.deepEqual(await backend.readFile("/file"), new Uint8Array([1]));
  });
}

test("recursive removal of a file works on an entry-only atomic backend", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/file", new Uint8Array([1]));
  const backend = new Proxy(memory, { get(target, key) {
    if (key === "fuse") return undefined;
    if (key === "capabilities") return { ...target.capabilities, atomicTreeRemoval: false };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const fs = createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/org": backend } });
  const shell = new Shell({ fs, commands: new CommandRegistry(filesystemCommands()) });
  try {
    const result = await shell.exec("rm -r /org/file");
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(memory.lstat("/file"), { code: "ENOENT" });
  } finally { await shell.dispose(); }
});

test("shell preserves mounted Memory ancestor guards at the removal boundary", async () => {
  const root = createMemoryFileSystem();
  await root.mkdir("/outer");
  const memory = createMemoryFileSystem();
  await memory.mkdir("/parent");
  await memory.writeFile("/parent/file", new Uint8Array([1]));
  const backend = new Proxy(memory, { get(target, key) {
    if (key === "rm") return async (...args: Parameters<typeof memory.rm>) => {
      await root.rename("/outer", "/old");
      await root.mkdir("/outer");
      return target.rm(...args);
    };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const fs = createMountFileSystem({ root, mounts: { "/outer/org": backend } });
  const shell = new Shell({ fs, commands: new CommandRegistry(filesystemCommands()) });
  try {
    const result = await shell.exec("rm /outer/org/parent/file");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EAGAIN/);
    assert.deepEqual(await memory.readFile("/parent/file"), new Uint8Array([1]));
  } finally { await shell.dispose(); }
});

for (const kind of kinds) {
  for (const surface of ["mounted", "direct"] as const) {
    if (surface === "direct" && kind !== "real" && kind !== "overlay") continue;
    for (const condition of ["commitGuard", "expected", "parent", "ancestors"] as const) {
      for (const recursive of [false, true]) {
        test(`${surface} ${kind} enforces or rejects ${condition}-only rm, recursive=${recursive}`, async () => {
          const { backend, mounted } = await fixture(kind);
          const fs = surface === "mounted" ? mounted : backend;
          const prefix = surface === "mounted" ? "/org" : "";
          const target = recursive ? "/folder" : "/file";
          let calls = 0;
          const options: RemoveOptions & Partial<ConditionalMutationBinding> = {
            recursive, force: true,
            ...(condition === "commitGuard" ? { commitGuard: () => { calls++; throw new FsError("EAGAIN"); } } : {}),
            ...(condition === "expected" ? { expected: await fs.lstat(`${prefix}/untouched`) } : {}),
            ...(condition === "parent" ? { parent: await fs.lstat(`${prefix}/empty`) } : {}),
            ...(condition === "ancestors" ? { ancestors: await Promise.all((prefix ? ["/", prefix] : ["/"]).map(async path => ({ path, stat: await fs.lstat(path) }))) } : {}),
          };
          const supported = kind === "quota" && recursive && condition !== "ancestors";
          await assert.rejects(fs.rm(`${prefix}${target}`, options), { code: supported ? "EAGAIN" : "ENOTSUP" });
          assert.equal(calls, supported && condition === "commitGuard" ? 1 : 0);
          assert.deepEqual(await backend.readFile(recursive ? "/folder/file" : "/file"), new Uint8Array([1]));
          assert.deepEqual(await backend.readFile("/untouched"), new Uint8Array([1]));
        });
      }
    }
  }
}

test("direct Overlay rejects conditions before removing an upper entry", async () => {
  const { backend } = await fixture("overlay");
  await backend.writeFile("/file", new Uint8Array([2]));
  const options = { force: true, commitGuard: () => { throw new Error("must not run"); } };
  await assert.rejects(backend.rm("/file", options), { code: "ENOTSUP" });
  assert.deepEqual(await backend.readFile("/file"), new Uint8Array([2]));
});
