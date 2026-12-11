import { createMemFs } from "../testing/filesystem.js";
import { mkdirFusePath, symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { discoverWorkflowDocs, resolveWorkflowPath, type DiscoverDocsOptions } from "./paths.js";

const cwd = "/repo";
const homeDir = "/home/test";

type TestFs = DiscoverDocsOptions["fs"];

async function createFs(
  files: Record<string, string>,
  directories: string[] = [],
  links: Record<string, string> = {}
): Promise<TestFs> {
  const fs = await createMemFs(files);
  for (const directory of [cwd, homeDir, ...directories])
    await mkdirFusePath(fs, directory, { recursive: true });
  for (const [linkPath, targetPath] of Object.entries(links))
    await symlinkFusePath(fs, targetPath, linkPath);
  return fs;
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

describe("resolveWorkflowPath", () => {
  it("returns absolute paths as-is", () => {
    expect(resolveWorkflowPath("/tmp/workflow.md", cwd, homeDir)).toBe("/tmp/workflow.md");
  });

  it("expands a bare tilde to the home directory", () => {
    expect(resolveWorkflowPath("~", cwd, homeDir)).toBe("/home/test");
  });

  it("resolves relative paths against cwd", () => {
    expect(resolveWorkflowPath("docs/workflow.md", cwd, homeDir)).toBe("/repo/docs/workflow.md");
  });

  it("expands tilde paths to the home directory", () => {
    expect(resolveWorkflowPath("~/.poe-code/experiments/test.md", cwd, homeDir)).toBe(
      "/home/test/.poe-code/experiments/test.md"
    );
  });
});

describe("discoverWorkflowDocs", () => {
  it("finds docs in the project directory", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "experiments",
      fs: await createFs({
        "/repo/.poe-code/experiments/alpha.md": "# alpha"
      })
    });

    expect(docs).toEqual(["/repo/.poe-code/experiments/alpha.md"]);
  });

  it("finds docs in the home directory", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "experiments",
      fs: await createFs({
        "/home/test/.poe-code/experiments/global.md": "# global"
      })
    });

    expect(docs).toEqual(["/home/test/.poe-code/experiments/global.md"]);
  });

  it("lets project docs shadow home docs with the same filename", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "experiments",
      fs: await createFs({
        "/repo/.poe-code/experiments/shared.md": "# project",
        "/home/test/.poe-code/experiments/shared.md": "# home",
        "/home/test/.poe-code/experiments/other.md": "# other"
      })
    });

    expect(docs).toEqual([
      "/home/test/.poe-code/experiments/other.md",
      "/repo/.poe-code/experiments/shared.md"
    ]);
  });

  it("returns sorted results", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "pipeline/plans",
      glob: "*.yaml",
      fs: await createFs({
        "/repo/.poe-code/pipeline/plans/plan-b.yaml": "tasks: []\n",
        "/repo/.poe-code/pipeline/plans/plan-a.yaml": "tasks: []\n",
        "/home/test/.poe-code/pipeline/plans/plan-c.yaml": "tasks: []\n"
      })
    });

    expect(docs).toEqual([
      "/home/test/.poe-code/pipeline/plans/plan-c.yaml",
      "/repo/.poe-code/pipeline/plans/plan-a.yaml",
      "/repo/.poe-code/pipeline/plans/plan-b.yaml"
    ]);
  });

  it("uses the default workflow glob for pipeline docs", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "pipeline/plans",
      fs: await createFs({
        "/repo/.poe-code/pipeline/plans/plan-a.yaml": "tasks: []\n",
        "/repo/.poe-code/pipeline/plans/notes.md": "# ignore"
      })
    });

    expect(docs).toEqual(["/repo/.poe-code/pipeline/plans/plan-a.yaml"]);
  });

  it("returns empty arrays for empty directories", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "experiments",
      fs: await createFs({}, ["/repo/.poe-code/experiments", "/home/test/.poe-code/experiments"])
    });

    expect(docs).toEqual([]);
  });

  it("returns empty arrays for missing directories", async () => {
    await expect(
      discoverWorkflowDocs({
        cwd,
        homeDir,
        subDirectory: "experiments",
        fs: await createFs({})
      })
    ).resolves.toEqual([]);
  });

  it("does not treat inherited lookup error codes as missing directories", async () => {
    const raw = await createFs({
      "/repo/.poe-code/experiments/alpha.md": "# alpha"
    });
    const fs: TestFs = {
      ...raw,
      lookup: async (parent, name, options) => {
        if (new TextDecoder().decode(name) === "experiments") {
          throw new Error("lookup denied");
        }

        return raw.lookup(parent, name, options);
      }
    };

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(
        discoverWorkflowDocs({
          cwd,
          homeDir,
          subDirectory: "experiments",
          fs
        })
      ).rejects.toThrow("lookup denied");
    });
  });

  it("returns empty arrays when a workflow path points to a file instead of a directory", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "experiments",
      fs: await createFs({
        "/repo/.poe-code/experiments": "not a directory"
      })
    });

    expect(docs).toEqual([]);
  });

  it("does not discover documents through a symlinked project directory", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "ralph/plans",
      fs: await createFs(
        { "/outside-docs/external.md": "# external" },
        ["/repo/.poe-code/ralph", "/outside-docs"],
        { "/repo/.poe-code/ralph/plans": "/outside-docs" }
      )
    });

    expect(docs).toEqual([]);
  });

  it("does not discover symlinked documents inside workflow directories", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "ralph/plans",
      fs: await createFs(
        {
          "/outside-docs/external.md": "# external",
          "/repo/.poe-code/ralph/plans/local.md": "# local"
        },
        ["/repo/.poe-code/ralph/plans", "/outside-docs"],
        { "/repo/.poe-code/ralph/plans/linked.md": "/outside-docs/external.md" }
      )
    });

    expect(docs).toEqual(["/repo/.poe-code/ralph/plans/local.md"]);
  });

  it("does not discover documents through a symlinked global directory", async () => {
    const docs = await discoverWorkflowDocs({
      cwd,
      homeDir,
      subDirectory: "ralph/plans",
      fs: await createFs(
        { "/outside-docs/global.md": "# global" },
        ["/home/test/.poe-code/ralph", "/outside-docs"],
        { "/home/test/.poe-code/ralph/plans": "/outside-docs" }
      )
    });

    expect(docs).toEqual([]);
  });

  it("rejects subdirectories that escape the workflow state roots", async () => {
    await expect(
      discoverWorkflowDocs({
        cwd: "/repo/project",
        homeDir: "/home/test/user",
        subDirectory: "../../secrets",
        fs: await createFs({
          "/repo/secrets/outside.md": "# outside",
          "/home/test/secrets/global.md": "# global"
        })
      })
    ).rejects.toThrow("Workflow subdirectory must remain within the state root");
  });
});
