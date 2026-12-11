import { describe, expect, it } from "vitest";
import { createMemFs } from "../testing/filesystem.js";
import {
  mkdirFusePath,
  readFuseDirectory,
  renameFusePath,
  symlinkFusePath
} from "@poe-platform/safe-fs/runtime-core";
import path from "node:path";
import {
  ensureSafeRunLogDir,
  makeRunLogFileName,
  resolveRunLogDir,
  slugifyPlanPath
} from "./run-logs.js";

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

function expectPlanSlug(planPath: string, prefix: string): void {
  const slug = slugifyPlanPath(planPath);
  expect(slug.startsWith(`${prefix}-`)).toBe(true);
  expect(slug.length).toBeGreaterThan(prefix.length + 1);
}

describe("slugifyPlanPath", () => {
  it("lowercases, strips the extension, and dasherizes the basename", () => {
    expectPlanSlug("/repo/docs/plans/My Feature.md", "my-feature");
  });

  it("preserves dashes and underscores", () => {
    expectPlanSlug("docs/plans/fix_auth-bug.md", "fix_auth-bug");
  });

  it("collapses runs of non-alphanumeric characters", () => {
    expectPlanSlug("docs/plans/weird  ??  name.md", "weird-name");
  });

  it("keeps digits", () => {
    expectPlanSlug("docs/plans/issue-1234.md", "issue-1234");
  });

  it("handles files without an extension", () => {
    expectPlanSlug("docs/plans/Plan", "plan");
  });
});

describe("resolveRunLogDir", () => {
  it("joins homeDir/.poe-code/logs/<runner>/<slug>", () => {
    expect(
      resolveRunLogDir({
        planPath: "/repo/docs/plans/My Feature.md",
        runner: "superintendent",
        homeDir: "/home/test"
      })
    ).toBe("/home/test/.poe-code/logs/superintendent/my-feature-e7bbf2588fe1");
  });

  it("keeps plans with the same basename in distinct log directories", () => {
    const apiLogDir = resolveRunLogDir({
      planPath: "/repo/docs/plans/api/plan.md",
      runner: "pipeline",
      homeDir: "/home/test"
    });
    const authLogDir = resolveRunLogDir({
      planPath: "/repo/docs/plans/auth/plan.md",
      runner: "pipeline",
      homeDir: "/home/test"
    });

    expect(apiLogDir).not.toBe(authLogDir);
  });

  it("rejects runner names that escape the log root", () => {
    expect(() =>
      resolveRunLogDir({
        planPath: "/repo/docs/plans/review.md",
        runner: "../../../outside",
        homeDir: "/home/test"
      })
    ).toThrow("Runner must remain within the log root");
  });
});

describe("ensureSafeRunLogDir", () => {
  const homeDir = "/home/test";
  const options = { planPath: "/repo/docs/plans/review.md", runner: "pipeline", homeDir };
  it("preserves native access-denied error identity", async () => {
    const fs = await createMemFs();
    const failure = { code: "EACCES" };
    fs.lookup = async () => {
      throw failure;
    };
    await expect(ensureSafeRunLogDir({ ...options, fs })).rejects.toBe(failure);
  });
  it("creates a runner directory through the native filesystem", async () => {
    const fs = await createMemFs();
    const logDir = await ensureSafeRunLogDir({ ...options, fs });
    expect(logDir).toBe(resolveRunLogDir(options));
    expect(await readFuseDirectory(fs, logDir)).toEqual([]);
  });

  it.each(["logs", "logs/pipeline"])(
    "rejects a symlinked %s ancestor outside the state directory",
    async (link) => {
      const fs = await createMemFs();
      const stateDir = path.join(homeDir, ".poe-code");
      const outsideDir = path.join(homeDir, "outside");
      await mkdirFusePath(fs, path.dirname(path.join(stateDir, link)), { recursive: true });
      await mkdirFusePath(fs, outsideDir, { recursive: true });
      await symlinkFusePath(fs, outsideDir, path.join(stateDir, link));
      await expect(ensureSafeRunLogDir({ ...options, fs })).rejects.toMatchObject({
        code: "EACCES"
      });
      expect(await readFuseDirectory(fs, outsideDir)).toEqual([]);
    }
  );

  it("does not treat inherited lookup error codes as missing ancestors", async () => {
    const fs = await createMemFs();
    const lookup = fs.lookup.bind(fs);
    fs.lookup = async (parent, name, options) => {
      if (new TextDecoder().decode(name) === "pipeline") throw new Error("runner lookup denied");
      return lookup(parent, name, options);
    };
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(ensureSafeRunLogDir({ ...options, fs })).rejects.toThrow("runner lookup denied");
    });
  });

  it("creates logs under the retained state directory if its name is replaced", async () => {
    const fs = await createMemFs();
    const stateDir = path.join(homeDir, ".poe-code");
    await mkdirFusePath(fs, stateDir, { recursive: true });
    const mkdir = fs.mkdir!.bind(fs);
    let replaced = false;
    fs.mkdir = async (parent, name, mode, mutation) => {
      if (!replaced && new TextDecoder().decode(name) === "logs") {
        replaced = true;
        await renameFusePath(fs, stateDir, `${stateDir}-old`);
        await mkdirFusePath(fs, stateDir);
      }
      return mkdir(parent, name, mode, mutation);
    };
    const result = await ensureSafeRunLogDir({ ...options, fs });
    expect(replaced).toBe(true);
    expect(await readFuseDirectory(fs, stateDir)).toEqual([]);
    expect(await readFuseDirectory(fs, result.replace(".poe-code/", ".poe-code-old/"))).toEqual([]);
  });
});

describe("makeRunLogFileName", () => {
  it("formats as YYYYMMDD-HHMMSS-mmm-<role>.jsonl using UTC", () => {
    const date = new Date(Date.UTC(2026, 3, 18, 19, 50, 7, 123));
    expect(makeRunLogFileName("builder", date)).toBe("20260418-195007-123-builder.jsonl");
  });

  it("slugifies the role", () => {
    const date = new Date(Date.UTC(2026, 3, 18, 0, 0, 0, 0));
    expect(makeRunLogFileName("Inspector: Code Quality", date)).toBe(
      "20260418-000000-000-inspector-code-quality.jsonl"
    );
  });

  it("falls back to 'role' when the label is empty after slugification", () => {
    const date = new Date(Date.UTC(2026, 3, 18, 0, 0, 0, 0));
    expect(makeRunLogFileName("!!!", date)).toBe("20260418-000000-000-role.jsonl");
  });
});
