import { readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import { TaskNotFoundError } from "@poe-code/task-list";
import { createMemFs as createFs } from "../testing/filesystem.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { setattrFusePath } from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { archivePlan, discoverPlans, openPlanList } from "./plans.js";

const cwd = "/repo";
const homeDir = "/home/test";
const planDirectory = ".poe-code/plans";
const resolvedPlanDirectory = "/repo/.poe-code/plans";

type TestFs = FuseFileSystem;

function planDoc(options: {
  kind?: string;
  name?: string;
  state?: string;
  readiness?: string;
  body?: string;
}): string {
  const frontmatter = [
    options.kind === undefined ? undefined : `kind: ${options.kind}`,
    options.name === undefined ? undefined : `name: ${options.name}`,
    options.readiness === undefined ? undefined : `readiness: ${options.readiness}`,
    `state: ${options.state ?? "draft"}`
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  return `---
${frontmatter}
---

${options.body ?? ""}`;
}

async function readSortedDirectory(rawFs: TestFs, directory: string): Promise<string[]> {
  return (await readFuseDirectory(rawFs, directory))
    .map((entry) => new TextDecoder().decode(entry.name))
    .sort();
}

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

describe("plans", () => {
  it("discoverPlans returns plans with kind from frontmatter and metadata", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-build-pipeline.md": planDoc({
        kind: "pipeline",
        name: "Build pipeline",
        readiness: "ready"
      })
    });

    await expect(
      discoverPlans({
        cwd,
        homeDir,
        planDirectory,
        fs
      })
    ).resolves.toEqual([
      {
        id: "build-pipeline",
        name: "Build pipeline",
        kind: "pipeline",
        readiness: "ready",
        absolutePath: "/repo/.poe-code/plans/01-build-pipeline.md",
        displayPath: ".poe-code/plans/01-build-pipeline.md"
      }
    ]);

    const taskList = await openPlanList({
      cwd,
      homeDir,
      planDirectory,
      fs
    });
    await expect(taskList.list("plans").get("build-pipeline")).resolves.toMatchObject({
      metadata: {
        kind: "pipeline",
        readiness: "ready"
      }
    });
  });

  it("sorts ready plans before drafts with filename ordering when modification times tie", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-draft.md": planDoc({ kind: "pipeline", name: "Draft" }),
      "/repo/.poe-code/plans/02-ready.md": planDoc({
        kind: "pipeline",
        name: "Ready",
        readiness: "ready"
      }),
      "/repo/.poe-code/plans/03-explicit-draft.md": planDoc({
        kind: "pipeline",
        name: "Explicit draft",
        readiness: "draft"
      })
    });
    await setattrFusePath(fs, "/repo/.poe-code/plans/01-draft.md", {
      atimeNs: 1_000_000_000n,
      mtimeNs: 1_000_000_000n
    });
    await setattrFusePath(fs, "/repo/.poe-code/plans/02-ready.md", {
      atimeNs: 1_000_000_000n,
      mtimeNs: 1_000_000_000n
    });
    await setattrFusePath(fs, "/repo/.poe-code/plans/03-explicit-draft.md", {
      atimeNs: 1_000_000_000n,
      mtimeNs: 1_000_000_000n
    });

    const plans = await discoverPlans({ cwd, homeDir, planDirectory, fs });

    expect(plans.map(({ id, readiness }) => ({ id, readiness }))).toEqual([
      { id: "ready", readiness: "ready" },
      { id: "draft", readiness: "draft" },
      { id: "explicit-draft", readiness: "draft" }
    ]);
  });

  it("sorts plans by newest modification time within each readiness group", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/ready-older.md": planDoc({ readiness: "ready" }),
      "/repo/.poe-code/plans/ready-newer.md": planDoc({ readiness: "ready" }),
      "/repo/.poe-code/plans/draft-older.md": planDoc({}),
      "/repo/.poe-code/plans/draft-newer.md": planDoc({})
    });
    await setattrFusePath(fs, "/repo/.poe-code/plans/ready-older.md", {
      atimeNs: 1_000_000_000n,
      mtimeNs: 1_000_000_000n
    });
    await setattrFusePath(fs, "/repo/.poe-code/plans/ready-newer.md", {
      atimeNs: 4_000_000_000n,
      mtimeNs: 4_000_000_000n
    });
    await setattrFusePath(fs, "/repo/.poe-code/plans/draft-older.md", {
      atimeNs: 2_000_000_000n,
      mtimeNs: 2_000_000_000n
    });
    await setattrFusePath(fs, "/repo/.poe-code/plans/draft-newer.md", {
      atimeNs: 3_000_000_000n,
      mtimeNs: 3_000_000_000n
    });

    const plans = await discoverPlans({ cwd, homeDir, planDirectory, fs });

    expect(plans.map((plan) => plan.id)).toEqual([
      "ready-newer",
      "ready-older",
      "draft-newer",
      "draft-older"
    ]);
  });

  it("rejects unsupported readiness metadata", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/invalid.md": planDoc({ readiness: "review" })
    });

    await expect(discoverPlans({ cwd, homeDir, planDirectory, fs })).rejects.toThrow(
      'Invalid plan readiness "review"'
    );
  });

  it("discoverPlans filters by kind", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-first.md": planDoc({
        kind: "plan",
        name: "First"
      }),
      "/repo/.poe-code/plans/02-second.md": planDoc({
        kind: "pipeline",
        name: "Second"
      })
    });

    const plans = await discoverPlans({
      cwd,
      homeDir,
      planDirectory,
      kinds: ["pipeline"],
      fs
    });

    expect(plans).toEqual([
      {
        id: "second",
        name: "Second",
        kind: "pipeline",
        readiness: "draft",
        absolutePath: "/repo/.poe-code/plans/02-second.md",
        displayPath: ".poe-code/plans/02-second.md"
      }
    ]);
  });

  it("discoverPlans skips plans with no frontmatter when filtering by kind", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-bare.md": `# Plain doc

No frontmatter here.
`,
      "/repo/.poe-code/plans/02-pipeline.md": planDoc({
        kind: "pipeline",
        name: "Pipe"
      })
    });

    const plans = await discoverPlans({
      cwd,
      homeDir,
      planDirectory,
      kinds: ["pipeline"],
      fs
    });

    expect(plans.map((plan) => plan.id)).toEqual(["pipeline"]);
  });

  it("discoverPlans includes plans with no frontmatter under default kind 'plan'", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-bare.md": `# Plain doc

No frontmatter here.
`
    });

    const plans = await discoverPlans({
      cwd,
      homeDir,
      planDirectory,
      fs
    });

    expect(plans).toEqual([
      {
        id: "bare",
        name: "bare",
        kind: "plan",
        readiness: "draft",
        absolutePath: "/repo/.poe-code/plans/01-bare.md",
        displayPath: ".poe-code/plans/01-bare.md"
      }
    ]);
  });

  it("discoverPlans defaults kind to plan and supports unprefixed filenames", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/backlog.md": planDoc({
        name: "Backlog"
      })
    });

    const plans = await discoverPlans({
      cwd,
      homeDir,
      planDirectory,
      kinds: ["plan"],
      fs
    });

    expect(plans).toEqual([
      {
        id: "backlog",
        name: "Backlog",
        kind: "plan",
        readiness: "draft",
        absolutePath: "/repo/.poe-code/plans/backlog.md",
        displayPath: ".poe-code/plans/backlog.md"
      }
    ]);
  });

  it("discoverPlans formats display paths under the home directory", async () => {
    const fs = await createFs({
      "/home/test/.poe-code/plans/01-global.md": planDoc({
        kind: "pipeline",
        name: "Global"
      })
    });

    const plans = await discoverPlans({
      cwd,
      homeDir,
      planDirectory: "~/.poe-code/plans",
      fs
    });

    expect(plans).toEqual([
      {
        id: "global",
        name: "Global",
        kind: "pipeline",
        readiness: "draft",
        absolutePath: "/home/test/.poe-code/plans/01-global.md",
        displayPath: "~/.poe-code/plans/01-global.md"
      }
    ]);
  });

  it("discoverPlans returns an empty list when the directory does not exist", async () => {
    const fs = await createFs();

    await expect(
      discoverPlans({
        cwd,
        homeDir,
        planDirectory,
        fs
      })
    ).resolves.toEqual([]);
  });

  it("does not treat inherited stat error codes as missing plan directories", async () => {
    const rawFs = await createFs();
    const fs: FuseFileSystem = {
      ...rawFs,
      lookup: async (parent, name, options) => {
        if (new TextDecoder().decode(name) === "repo") {
          throw new Error("stat denied");
        }

        return rawFs.lookup(parent, name, options);
      }
    };

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(
        discoverPlans({
          cwd,
          homeDir,
          planDirectory,
          fs
        })
      ).rejects.toThrow("stat denied");
    });
  });

  it("discoverPlans ignores archive and non-plan subdirectories", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-active.md": planDoc({
        name: "Active"
      }),
      "/repo/.poe-code/plans/archive/archived.md": planDoc({
        name: "Archived"
      }),
      "/repo/.poe-code/plans/notes/note.md": planDoc({
        name: "Nested"
      })
    });

    const plans = await discoverPlans({
      cwd,
      homeDir,
      planDirectory,
      fs
    });

    expect(plans.map((plan) => plan.id)).toEqual(["active"]);
  });

  it("rejects duplicate normalized active plan identifiers", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-feature.md": planDoc({ name: "First" }),
      "/repo/.poe-code/plans/02-feature.md": planDoc({ name: "Second" })
    });

    await expect(discoverPlans({ cwd, homeDir, planDirectory, fs })).rejects.toThrow(
      /duplicate.*feature/i
    );
  });

  it("archivePlan moves files to archive without renumbering remaining plans", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-first.md": planDoc({
        name: "First"
      }),
      "/repo/.poe-code/plans/02-second.md": planDoc({
        name: "Second"
      }),
      "/repo/.poe-code/plans/03-third.md": planDoc({
        name: "Third"
      })
    });

    const archivedPath = await archivePlan({
      cwd,
      homeDir,
      planDirectory,
      id: "second",
      fs
    });

    expect(archivedPath).toBe("/repo/.poe-code/plans/archive/second.md");

    await expect(readSortedDirectory(fs, resolvedPlanDirectory)).resolves.toEqual([
      "01-first.md",
      "03-third.md",
      "archive"
    ]);
    await expect(readSortedDirectory(fs, `${resolvedPlanDirectory}/archive`)).resolves.toEqual([
      "second.md"
    ]);

    const plans = await discoverPlans({
      cwd,
      homeDir,
      planDirectory,
      fs
    });

    expect(plans.map((plan) => plan.absolutePath).sort()).toEqual([
      "/repo/.poe-code/plans/01-first.md",
      "/repo/.poe-code/plans/03-third.md"
    ]);
  });

  it("archivePlan throws TaskNotFoundError for an unknown id", async () => {
    const fs = await createFs({
      "/repo/.poe-code/plans/01-known.md": planDoc({
        name: "Known"
      })
    });

    await expect(
      archivePlan({
        cwd,
        homeDir,
        planDirectory,
        id: "missing",
        fs
      })
    ).rejects.toBeInstanceOf(TaskNotFoundError);
  });
});
