import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseRuntime, resolveRuntime, resolveRuntimeSync } from "../src/runtime.js";

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@poe-code/safe-fs/node", () => ({ openRealFuseFileSystem: open }));
afterEach(() => open.mockReset());

it("keeps host and prebuilt Docker resolution independent of native storage", async () => {
  for (const runtime of [parseRuntime({ type: "host" }), parseRuntime({ type: "docker", image: "image" })]) {
    const input = { cwd: "/repo", config: { runtime } };
    expect(resolveRuntimeSync(input)).toEqual(await resolveRuntime(input));
  }
  expect(open).not.toHaveBeenCalled();
});

it.each([false, true])("resolves native FUSE paths and closes only owned sessions (borrowed=%s)", async borrowed => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo/.poe-code", { recursive: true });
  await writeFuseFile(fs, "/repo/.poe-code/Dockerfile", new TextEncoder().encode("FROM scratch"));
  open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy");
  try {
    await expect(resolveRuntime({ cwd: "/repo", config: { runtime: parseRuntime({ type: "docker" }) }, ...(borrowed ? { fs } : {}) }))
      .resolves.toMatchObject({ dockerfilePath: "/repo/.poe-code/Dockerfile", buildContext: "/repo" });
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
    expect(open).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  } finally { await fs.destroy(); }
});

it("confines native Docker inputs to the retained runtime root", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  await mkdirFusePath(fs, "/outside");
  await writeFuseFile(fs, "/outside/Dockerfile", new TextEncoder().encode("FROM scratch"));
  await symlinkFusePath(fs, "/outside", "/repo/escape");
  try {
    await expect(resolveRuntime({ cwd: "/repo", fs, config: { runtime: parseRuntime({ type: "docker", dockerfile: "escape/Dockerfile" }) } }))
      .rejects.toThrow("runtime.dockerfile must remain inside runtime cwd /repo");
  } finally { await fs.destroy(); }
});

it("accepts directory names beginning with two dots inside the runtime root", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo/..build", { recursive: true });
  await writeFuseFile(fs, "/repo/..build/Dockerfile", new TextEncoder().encode("FROM scratch"));
  try {
    await expect(resolveRuntime({ cwd: "/repo", fs, config: { runtime: parseRuntime({ type: "docker", dockerfile: "..build/Dockerfile", build_context: "..build" }) } }))
      .resolves.toMatchObject({ dockerfilePath: "/repo/..build/Dockerfile", buildContext: "/repo/..build" });
  } finally { await fs.destroy(); }
});
