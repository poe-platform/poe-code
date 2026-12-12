import { createNativeFs } from "../testing/filesystem.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import {
  readFuseFile,
  openFuseFile,
  symlinkFusePath,
  readFuseDirectory,
  resolveFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  archivePlan,
  deletePlan,
  editFile,
  editPlan,
  resolveEditor,
  restorePlanFromLater,
  unarchivePlan,
  savePlanForLater,
  setPlanReadiness
} from "./actions.js";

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

describe("plan actions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("sets and replaces readiness without changing the plan body", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/feature.md": "---\nkind: pipeline\nreadiness: draft\n---\n# Feature\n"
    });

    await setPlanReadiness("/repo/docs/plans/feature.md", "ready", fs);

    await expect(
      readFuseFile(fs, "/repo/docs/plans/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("---\nkind: pipeline\nreadiness: ready\n---\n# Feature\n");
  });

  it("archives a plan into an archive subdirectory", async () => {
    const fs = await createNativeFs({
      "/repo/.poe-code/ralph/plans/plan.md": "# Plan"
    });

    const archivedPath = await archivePlan(
      {
        absolutePath: "/repo/.poe-code/ralph/plans/plan.md"
      },
      fs
    );

    expect(archivedPath).toBe("/repo/.poe-code/ralph/plans/archive/plan.md");
    await expect(
      readFuseFile(fs, "/repo/.poe-code/ralph/plans/archive/plan.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("# Plan");
    await expect(
      readFuseFile(fs, "/repo/.poe-code/ralph/plans/plan.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).rejects.toThrow();
  });

  it("unarchives a plan into its parent plan directory", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/archive/feature.md": "# Feature"
    });

    const restoredPath = await unarchivePlan(
      { absolutePath: "/repo/docs/plans/archive/feature.md" },
      fs
    );

    expect(restoredPath).toBe("/repo/docs/plans/feature.md");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("# Feature");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/archive/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).rejects.toThrow();
  });

  it("refuses to unarchive a plan outside an archive directory", async () => {
    const fs = await createNativeFs({ "/repo/docs/plans/feature.md": "# Feature" });

    await expect(
      unarchivePlan({ absolutePath: "/repo/docs/plans/feature.md" }, fs)
    ).rejects.toThrow("Plan is not archived");
  });

  it("does not overwrite an active plan when unarchiving", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/feature.md": "# Active",
      "/repo/docs/plans/archive/feature.md": "# Archived"
    });

    await expect(
      unarchivePlan({ absolutePath: "/repo/docs/plans/archive/feature.md" }, fs)
    ).rejects.toThrow("Unarchive destination already exists");
  });

  it("deletes a plan", async () => {
    const fs = await createNativeFs({
      "/repo/.poe-code/experiments/plan.md": "# Plan"
    });

    await deletePlan(
      {
        absolutePath: "/repo/.poe-code/experiments/plan.md"
      },
      fs
    );

    await expect(
      readFuseFile(fs, "/repo/.poe-code/experiments/plan.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).rejects.toThrow();
  });

  it("refuses to archive the plan directory README", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/README.md": "# Plans"
    });

    await expect(archivePlan({ absolutePath: "/repo/docs/plans/README.md" }, fs)).rejects.toThrow(
      "Refusing to archive plan directory README: /repo/docs/plans/README.md"
    );
    await expect(
      readFuseFile(fs, "/repo/docs/plans/README.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("# Plans");
  });

  it("refuses to delete the plan directory README", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/README.md": "# Plans"
    });

    await expect(deletePlan({ absolutePath: "/repo/docs/plans/README.md" }, fs)).rejects.toThrow(
      "Refusing to delete plan directory README: /repo/docs/plans/README.md"
    );
    await expect(
      readFuseFile(fs, "/repo/docs/plans/README.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("# Plans");
  });

  it("saves a plan for later with a persisted frontmatter reason", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/feature.md": "# Feature\n\nPlan body\n"
    });

    const savedPath = await savePlanForLater(
      {
        absolutePath: "/repo/docs/plans/feature.md",
        format: "markdown"
      },
      fs,
      { reason: "Blocked on API contract" }
    );

    expect(savedPath).toBe("/repo/docs/plans/later/feature.md");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).rejects.toThrow();
    await expect(
      readFuseFile(fs, "/repo/docs/plans/later/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toContain("saved_for_later:\n  reason: Blocked on API contract");
  });

  it("does not ask callers for a new reason when save-for-later metadata already exists", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/feature.md": [
        "---",
        "saved_for_later:",
        "  reason: Existing reason",
        "---",
        "# Feature"
      ].join("\n")
    });

    await savePlanForLater(
      {
        absolutePath: "/repo/docs/plans/feature.md",
        format: "markdown",
        savedForLater: {
          reason: "Existing reason"
        }
      },
      fs,
      {}
    );

    await expect(
      readFuseFile(fs, "/repo/docs/plans/later/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toContain("reason: Existing reason");
  });

  it("restores a saved-for-later plan without deleting its reason", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/later/feature.md": [
        "---",
        "saved_for_later:",
        "  reason: Existing reason",
        "---",
        "# Feature"
      ].join("\n")
    });

    const restoredPath = await restorePlanFromLater(
      {
        absolutePath: "/repo/docs/plans/later/feature.md"
      },
      fs
    );

    expect(restoredPath).toBe("/repo/docs/plans/feature.md");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toContain("reason: Existing reason");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/later/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).rejects.toThrow();
  });

  it("opens a file in the resolved editor", async () => {
    const spawnSync = vi.fn();

    editFile("/repo/.poe-code/pipeline/plans/plan.yaml", {
      env: { EDITOR: "code" },
      spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync
    });

    expect(spawnSync).toHaveBeenCalledWith("code", ["/repo/.poe-code/pipeline/plans/plan.yaml"], {
      stdio: "inherit"
    });
  });

  it("passes editor flags before the file path", async () => {
    const spawnSync = vi.fn(() => ({
      status: 0,
      signal: null,
      pid: 1,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      output: []
    }));

    editFile("/repo/docs/plans/plan.md", {
      env: { EDITOR: "code --wait" },
      spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync
    });

    expect(spawnSync).toHaveBeenCalledWith("code", ["--wait", "/repo/docs/plans/plan.md"], {
      stdio: "inherit"
    });
  });

  it("prefers VISUAL over EDITOR when both are set", async () => {
    expect(resolveEditor({ VISUAL: "code --wait", EDITOR: "vim" })).toBe("code --wait");
  });

  it("keeps escaped spaces inside editor command tokens", async () => {
    const spawnSync = vi.fn(() => ({
      status: 0,
      signal: null,
      pid: 1,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      output: []
    }));

    editFile("/repo/docs/plans/plan.md", {
      env: {
        EDITOR: "/Applications/Visual\\ Studio\\ Code.app/Contents/Resources/app/bin/code --wait"
      },
      spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync
    });

    expect(spawnSync).toHaveBeenCalledWith(
      "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      ["--wait", "/repo/docs/plans/plan.md"],
      { stdio: "inherit" }
    );
  });

  it("throws when an editor cannot be launched", async () => {
    const spawnSync = vi.fn(() => ({
      error: new Error("spawn failed"),
      status: null,
      signal: null,
      pid: 1,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      output: []
    }));

    expect(() =>
      editFile("/repo/docs/plans/plan.md", {
        env: { EDITOR: "code" },
        spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync
      })
    ).toThrow("spawn failed");
  });

  it("opens the plan in the editor and reports a change", async () => {
    const fs = await createNativeFs({
      "/repo/.poe-code/pipeline/plans/plan.yaml": "kind: pipeline"
    });
    const retained = await openFuseFile(fs, "/repo/.poe-code/pipeline/plans/plan.yaml", {
      flag: "a",
      access: "write"
    });
    const spawnSync = vi.fn(() => {
      void fs.write!(
        retained.ino,
        retained.fh,
        0n,
        new TextEncoder().encode("kind: pipeline\nversion: 1")
      );
      return {
        status: 0,
        signal: null,
        pid: 1,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        output: []
      };
    });

    await expect(
      editPlan("/repo/.poe-code/pipeline/plans/plan.yaml", {
        env: { EDITOR: "code" },
        spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync,
        fs
      })
    ).resolves.toEqual({ changed: true });

    expect(spawnSync).toHaveBeenCalledWith("code", ["/repo/.poe-code/pipeline/plans/plan.yaml"], {
      stdio: "inherit"
    });
  });

  it("reports no change when the editor leaves the plan untouched", async () => {
    const fs = await createNativeFs({ "/repo/docs/plans/plan.md": "# Plan" });
    const spawnSync = vi.fn(() => ({
      status: 0,
      signal: null,
      pid: 1,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      output: []
    }));

    await expect(
      editPlan("/repo/docs/plans/plan.md", {
        env: { EDITOR: "true" },
        spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync,
        fs
      })
    ).resolves.toEqual({ changed: false });
  });

  it("reports a change when the editor removes the plan", async () => {
    const fs = await createNativeFs({ "/repo/docs/plans/plan.md": "# Plan" });
    const parent = await resolveFusePath(fs, "/repo/docs/plans");
    const spawnSync = vi.fn(() => {
      void fs.unlink!(parent.ino, new TextEncoder().encode("plan.md"));
      return {
        status: 0,
        signal: null,
        pid: 1,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        output: []
      };
    });

    await expect(
      editPlan("/repo/docs/plans/plan.md", {
        env: { EDITOR: "code" },
        spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync,
        fs
      })
    ).resolves.toEqual({ changed: true });
  });

  it("fails fast when no editor env is set instead of guessing an editor", async () => {
    expect(() => resolveEditor({})).toThrow("Set $EDITOR");
  });

  it("treats a blank editor env value as unset", async () => {
    expect(() => resolveEditor({ EDITOR: "   " })).toThrow("Set $EDITOR");
  });

  it("does not spawn anything when no editor env is set", async () => {
    const spawnSync = vi.fn();

    expect(() =>
      editFile("/repo/docs/plans/plan.md", {
        env: {},
        spawnSync: spawnSync as unknown as typeof import("node:child_process").spawnSync
      })
    ).toThrow("Set $EDITOR");
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it("ignores inherited editor env values", async () => {
    await withObjectPrototypeProperties({ EDITOR: "polluted-editor" }, () => {
      expect(() => resolveEditor({})).toThrow("Set $EDITOR");
    });
  });

  it("does not overwrite an existing archived plan", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/plan.md": "# Current",
      "/repo/docs/plans/archive/plan.md": "# Historic"
    });

    await expect(archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, fs)).rejects.toThrow(
      "Archive destination already exists"
    );
    await expect(
      readFuseFile(fs, "/repo/docs/plans/archive/plan.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("# Historic");
  });

  it("does not treat inherited archive read error codes as missing destinations", async () => {
    const raw = await createNativeFs({ "/repo/docs/plans/plan.md": "# Current" });
    const fs: FuseFileSystem = {
      ...raw,
      lookup: async (parent, name, options) => {
        if (new TextDecoder().decode(name) === "archive") throw new Error("archive read denied");
        return raw.lookup(parent, name, options);
      }
    };

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, fs)).rejects.toThrow(
        "archive read denied"
      );
    });
  });

  it("rejects a symlinked archive directory", async () => {
    const fs = await createNativeFs({
      "/repo/docs/plans/plan.md": "# Current",
      "/outside/.keep": ""
    });
    await symlinkFusePath(fs, "/outside", "/repo/docs/plans/archive");

    await expect(archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, fs)).rejects.toThrow(
      /symbolic link/i
    );
    await expect(
      readFuseFile(fs, "/repo/docs/plans/plan.md").then((bytes) => new TextDecoder().decode(bytes))
    ).resolves.toBe("# Current");
    await expect(
      readFuseFile(fs, "/outside/plan.md").then((bytes) => new TextDecoder().decode(bytes))
    ).rejects.toThrow();
  });

  it("preserves archive creation errors with inherited missing codes", async () => {
    const raw = await createNativeFs({ "/repo/docs/plans/plan.md": "# Current" });
    const fs: FuseFileSystem = {
      ...raw,
      mkdir: async () => {
        throw new Error("archive creation denied");
      }
    };

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, fs)).rejects.toThrow(
        "archive creation denied"
      );
    });
  });

  it("removes a newly created archive directory when moving fails", async () => {
    const raw = await createNativeFs({ "/repo/docs/plans/plan.md": "# Current" });
    const fs: FuseFileSystem = {
      ...raw,
      rename: async () => {
        throw new Error("move failed");
      }
    };

    await expect(archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, fs)).rejects.toThrow(
      "move failed"
    );
    await expect(
      readFuseFile(raw, "/repo/docs/plans/plan.md").then((bytes) => new TextDecoder().decode(bytes))
    ).resolves.toBe("# Current");
    await expect(
      readFuseFile(raw, "/repo/docs/plans/archive/plan.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).rejects.toThrow();
    await expect(readFuseDirectory(raw, "/repo/docs/plans/archive")).rejects.toThrow();
  });
});
