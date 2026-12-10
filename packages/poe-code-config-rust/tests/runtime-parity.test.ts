import { describe, it, expect, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import * as own from "../dist/runtime.js";
import * as reference from "../../poe-code-config/dist/runtime.js";

for (const [name, api] of [["native companion", own], ["reference", reference]] as const) describe(name, () => {
  it("returns promises for host resolution and invalid config", async () => {
    const host = api.resolveRuntime({ cwd: "/repo", config: { runtime: api.parseRuntime(undefined) } });
    expect(host).toBeInstanceOf(Promise);
    expect(await host).toMatchObject({ runner: "host" });
    await expect(api.resolveRuntime({ cwd: "/repo", config: {} } as never)).rejects.toThrow("runtime config is required");
  });
  it("uses the injected native filesystem and rejects symlink escapes", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/repo/.poe-code", { recursive: true });
    await mkdirFusePath(fs, "/outside");
    for (const path of ["/repo/.poe-code/Dockerfile", "/outside/Dockerfile"])
      await writeFuseFile(fs, path, new TextEncoder().encode("FROM scratch"));
    const lookup = vi.spyOn(fs, 'lookup');
    try {
      const config = { runtime: api.parseRuntime({ type: "docker" }) };
      expect(await api.resolveRuntime({ cwd: "/repo", config, fs }))
        .toMatchObject({ dockerfilePath: "/repo/.poe-code/Dockerfile", buildContext: "/repo" });
      expect(lookup).toHaveBeenCalled();
      await symlinkFusePath(fs, "/outside", "/repo/escape");
      await expect(api.resolveRuntime({ cwd: "/repo", config: { runtime: api.parseRuntime({ type: "docker", dockerfile: "escape/Dockerfile" }) }, fs }))
        .rejects.toThrow("runtime.dockerfile must remain inside runtime cwd /repo");
    } finally { await fs.destroy(); }
  });
  it("maps only missing path errors and preserves other filesystem failures", async () => {
    for (const code of ["ENOENT", "ENOTDIR", "EIO"]) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/repo");
      const failure = Object.assign(new Error("filesystem failure"), { code });
      const lookup = fs.lookup.bind(fs);
      fs.lookup = async (ino, name, options) => {
        if (new TextDecoder().decode(name) === ".poe-code") throw failure;
        return lookup(ino, name, options);
      };
      try {
        const pending = api.resolveRuntime({ cwd: "/repo", config: { runtime: api.parseRuntime({ type: "docker" }) }, fs });
        if (code === "EIO") await expect(pending).rejects.toBe(failure);
        else await expect(pending).rejects.toThrow("Docker runtime requires image or a Dockerfile at /repo/.poe-code/Dockerfile");
      } finally { await fs.destroy(); }
    }
  });
  it("resolves relative runtime roots from the portable filesystem root", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/repo/.poe-code", { recursive: true });
    await writeFuseFile(fs, "/repo/.poe-code/Dockerfile", new TextEncoder().encode("FROM scratch"));
    try {
      expect(await api.resolveRuntime({ cwd: "repo", config: { runtime: api.parseRuntime({ type: "docker" }) }, fs }))
        .toMatchObject({ dockerfilePath: "/repo/.poe-code/Dockerfile", buildContext: "/repo" });
    } finally { await fs.destroy(); }
  });
});
