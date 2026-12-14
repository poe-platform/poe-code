import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-platform/safe-fs/core";

afterEach(() => {
  vi.doUnmock("node:fs/promises");
  vi.doUnmock("@poe-platform/safe-fs/node");
  vi.resetModules();
});

it.each([
  ["valid", ""],
  ["seek", "Installed native FUSE seek returned the wrong size"],
  ["read", "Installed native FUSE positioned read returned the wrong bytes"],
  ["release", "Installed native FUSE handle survived release"],
  ["directory-entries", "Installed native FUSE directory lost or repeated entries"],
  ["directory-cookie", "Installed native FUSE directory cookie must advance"],
  ["directory-replay", "Installed native FUSE directory cookie replay"],
  ["directory-release", "Installed native FUSE directory handle survived release"]
] as const)("checks the installed native filesystem: %s", async (defect, message) => {
  const expected = Buffer.from('{"name":"native-consumer"}');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/package.json", expected);
  await writeFuseFile(fs, "/second", expected);
  const destroy = vi.spyOn(fs, "destroy");
  const release = vi.spyOn(fs, "release");
  const releasedir = vi.spyOn(fs, "releasedir");
  if (defect === "seek") fs.seekEnd = async () => 0n;
  if (defect === "read") fs.read = async () => new Uint8Array();
  if (defect === "release") release.mockResolvedValue();
  if (defect === "directory-entries") fs.readdir = async () => ({ entries: [], eof: true });
  if (defect === "directory-cookie") {
    const readdir = fs.readdir.bind(fs);
    fs.readdir = async (...args) => {
      const page = await readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, nextOffset: 0n })) };
    };
  }
  if (defect === "directory-replay") {
    const readdir = fs.readdir.bind(fs);
    const seen = new Set<bigint>();
    fs.readdir = async (...args) => {
      if (args[2] !== 0n && seen.has(args[2])) return { entries: [], eof: true };
      seen.add(args[2]);
      return readdir(...args);
    };
  }
  if (defect === "directory-release") releasedir.mockResolvedValue();
  const open = vi.fn(async () => fs);
  vi.doMock("node:fs/promises", () => ({ readFile: async () => expected, readdir: async () => ["package.json", "second"] }));
  vi.doMock("@poe-platform/safe-fs/node", () => ({ openRealFuseFileSystem: open }));
  if (defect === "valid") await import("./fixtures/native-fuse-consumer.mjs");
  else await expect(import("./fixtures/native-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(open).toHaveBeenCalledExactlyOnceWith(process.cwd());
  expect(release).toHaveBeenCalledOnce();
  if (defect === "valid" || defect.startsWith("directory-")) expect(releasedir).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
});
