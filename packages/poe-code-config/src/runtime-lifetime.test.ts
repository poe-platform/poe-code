import { afterEach, expect, it, vi } from "vitest";
import { createFs as createMemFs } from "../../../tests/helpers/fuse-filesystem.js";
import { resolveRuntime, parseRuntime } from "./runtime.js";
import { resolveFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#config-filesystem", () => ({ openDefaultFileSystem: open }));
afterEach(() => {
  open.mockReset();
});

it.each([false, true])(
  "closes only owned native Docker configuration sessions (borrowed=%s)",
  async (borrowed) => {
    const fs = await createMemFs({ "/repo/.poe-code/Dockerfile": "FROM scratch" });
    open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, "destroy");
    await expect(
      resolveRuntime({
        cwd: "/repo",
        config: { runtime: parseRuntime({ type: "docker" }) },
        ...(borrowed ? { fs } : {})
      })
    ).resolves.toMatchObject({
      dockerfilePath: "/repo/.poe-code/Dockerfile",
      buildContext: "/repo"
    });
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
    expect(open).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  }
);

it("keeps the native lookup failure when host cleanup also fails", async () => {
  const fs = await createMemFs();
  open.mockResolvedValue(fs);
  const failure = new Error("lookup failed");
  vi.spyOn(fs, "lookup").mockRejectedValue(failure);
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("cleanup failed"));
  try {
    await expect(
      resolveRuntime({ cwd: "/repo", config: { runtime: parseRuntime({ type: "docker" }) } })
    ).rejects.toBe(failure);
  } finally {
    destroy.mockRestore();
  }
});

it("does not acquire host storage for host or prebuilt Docker runtimes", async () => {
  for (const runtime of [
    parseRuntime({ type: "host" }),
    parseRuntime({ type: "docker", image: "image" })
  ])
    await resolveRuntime({ cwd: "/repo", config: { runtime } });
  expect(open).not.toHaveBeenCalled();
});

it("preserves the path validation failure when releasing its retained root fails", async () => {
  const fs = await createMemFs({ "/repo/.poe-code/Dockerfile": "FROM scratch" });
  const root = await resolveFusePath(fs, "/repo");
  const forget = fs.forget.bind(fs);
  const release = vi.spyOn(fs, "forget").mockImplementation(async (ino, count) => {
    await forget(ino, count);
    if (ino === root.ino) throw new Error("root cleanup failed");
  });
  try {
    await expect(
      resolveRuntime({
        cwd: "/repo",
        fs,
        config: { runtime: parseRuntime({ type: "docker", build_context: ".." }) }
      })
    ).rejects.toThrow("runtime.build_context must remain inside runtime cwd /repo.");
  } finally {
    release.mockRestore();
    await root.forget();
  }
});

it.each(["/outside", "../outside"])(
  "rejects Docker input paths escaping cwd through a symlink to %s",
  async (target) => {
    const fs = await createMemFs({
      "/repo/.poe-code/Dockerfile": "FROM scratch",
      "/outside/Dockerfile": "FROM outside"
    });
    await symlinkFusePath(fs, target, "/repo/escape");
    for (const [field, value] of [
      ["dockerfile", "escape/Dockerfile"],
      ["build_context", "escape"]
    ]) {
      await expect(
        resolveRuntime({
          cwd: "/repo",
          fs,
          config: { runtime: parseRuntime({ type: "docker", [field]: value }) }
        })
      ).rejects.toThrow(`runtime.${field} must remain inside runtime cwd /repo.`);
    }
  }
);

it("resolves an absolute symlink that stays within the Docker runtime cwd", async () => {
  const fs = await createMemFs({ "/repo/build/Dockerfile": "FROM scratch" });
  await symlinkFusePath(fs, "/repo/build", "/repo/source");
  await expect(
    resolveRuntime({
      cwd: "/repo",
      fs,
      config: {
        runtime: parseRuntime({
          type: "docker",
          dockerfile: "source/Dockerfile",
          build_context: "source"
        })
      }
    })
  ).resolves.toMatchObject({
    dockerfilePath: "/repo/source/Dockerfile",
    buildContext: "/repo/source"
  });
});

it("accepts directory names beginning with two dots inside the runtime root", async () => {
  const fs = await createMemFs({ "/repo/..build/Dockerfile": "FROM scratch" });
  await expect(
    resolveRuntime({
      cwd: "/repo",
      fs,
      config: { runtime: parseRuntime({ type: "docker", dockerfile: "..build/Dockerfile", build_context: "..build" }) }
    })
  ).resolves.toMatchObject({ dockerfilePath: "/repo/..build/Dockerfile", buildContext: "/repo/..build" });
});
