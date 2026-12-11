import { openRealFuseFileSystem } from "@poe-platform/safe-fs/node";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { uploadWorkspace, downloadWorkspace } from "./workspace-transfer.js";

vi.mock("@poe-platform/safe-fs/node", () => ({ openRealFuseFileSystem: vi.fn() }));

it("transfers files through the shared native core and keeps injected cores borrowed", async () => {
  const fs = createMemoryFuseFileSystem();
  const remoteFs = createMemoryFuseFileSystem();
  onTestFinished(async () => { await fs.destroy(); await remoteFs.destroy(); });
  await mkdirFusePath(fs, "/repo");
  await writeFuseFile(fs, "/repo/file", new TextEncoder().encode("original"));
  const env = { cwd: "/repo", uploadDir: "/upload", fs, remoteFs };
  expect(await uploadWorkspace(env, {})).toMatchObject({ files: 1, bytes: 8 });
  await writeFuseFile(remoteFs, "/workspace/file", new TextEncoder().encode("changed"));
  expect(await downloadWorkspace(env, { conflictPolicy: "refuse" })).toMatchObject({ files: 1, conflicts: [] });
  expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/file"))).toBe("changed");
  expect((await remoteFs.getattr(remoteFs.root)).type).toBe("directory");
});

it.each(["upload", "download"])("closes the default native core after %s succeeds or fails", async operation => {
  for (const fails of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const destroy = vi.spyOn(fs, "destroy");
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    await mkdirFusePath(fs, "/repo");
    const fault = new Error("transfer failed");
    if (fails) vi.spyOn(fs, "lookup").mockRejectedValue(fault);
    const env = { cwd: "/repo", uploadDir: "/upload" };
    const result = operation === "upload" ? uploadWorkspace(env, {}) : downloadWorkspace(env, { conflictPolicy: "refuse" });
    if (fails) await expect(result).rejects.toBe(fault);
    else await expect(result).resolves.toMatchObject({ files: 0, bytes: 0 });
    expect(destroy).toHaveBeenCalledOnce();
  }
});
