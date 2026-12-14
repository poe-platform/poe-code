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
  ["release", "Installed native FUSE handle survived release"]
] as const)("checks the installed native filesystem: %s", async (defect, message) => {
  const expected = Buffer.from('{"name":"native-consumer"}');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/package.json", expected);
  const destroy = vi.spyOn(fs, "destroy");
  const release = vi.spyOn(fs, "release");
  if (defect === "seek") fs.seekEnd = async () => 0n;
  if (defect === "read") fs.read = async () => new Uint8Array();
  if (defect === "release") release.mockResolvedValue();
  const open = vi.fn(async () => fs);
  vi.doMock("node:fs/promises", () => ({ readFile: async () => expected }));
  vi.doMock("@poe-platform/safe-fs/node", () => ({ openRealFuseFileSystem: open }));
  if (defect === "valid") await import("./fixtures/native-fuse-consumer.mjs");
  else await expect(import("./fixtures/native-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(open).toHaveBeenCalledExactlyOnceWith(process.cwd());
  expect(release).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
});
