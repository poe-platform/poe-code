import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFs } from "../../../packages/config-mutations/testing/native.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
let fs: FuseFileSystem;

const { resolveTasksOptions, resolveWorkflowTasksOptions, TasksOptionsError } = await import(
  "./tasks-options.js"
);

async function withObjectPrototypeCode<T>(code: string, callback: () => Promise<T>): Promise<T> {
  return withObjectPrototypeProperties({ code }, callback);
}

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T>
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
      if (descriptor) {
        Object.defineProperty(Object.prototype, key, descriptor);
      } else {
        delete (Object.prototype as Record<string, unknown>)[key];
      }
    }
  }
}

async function seedWorkflow(frontmatter: string): Promise<void> {
  await writeFuseFile(fs, "/repo/WORKFLOW.md", new TextEncoder().encode(["---", frontmatter.trim(), "---", "# Workflow", ""].join("\n")));
}

describe("resolveTasksOptions", () => {
  beforeEach(async () => {
    fs = await createFs({}, "/repo");
  });

  it("--states overrides frontmatter", async () => {
    await seedWorkflow(`
maestro:
  active_states:
    - queued
  terminal_states:
    - done
tasks:
  repo: frontmatter/repo
`);

    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md",
        states: "triage, blocked ,done",
        repo: "flag/repo"
      }, fs)
    ).resolves.toEqual({
      owner: "acme",
      number: 12,
      requiredStates: ["triage", "blocked", "done"],
      repo: "flag/repo",
      workflowPath: "/repo/WORKFLOW.md"
    });
  });

  it("reads required states from the maestro active and terminal union", async () => {
    await seedWorkflow(`
maestro:
  active_states:
    - queued
    - agent-running
    - queued
  terminal_states:
    - done
    - failed
tasks:
  repo: frontmatter/repo
`);

    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md"
      }, fs)
    ).resolves.toEqual({
      owner: "acme",
      number: 12,
      requiredStates: ["queued", "agent-running", "done", "failed"],
      repo: "frontmatter/repo",
      workflowPath: "/repo/WORKFLOW.md"
    });
  });

  it("expands maestroTaskStateMachine references", async () => {
    await seedWorkflow(`
maestro:
  state_machine: maestroTaskStateMachine
`);

    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md"
      }, fs)
    ).resolves.toMatchObject({
      requiredStates: ["queued", "agent-running", "human-review", "done", "failed", "archived"]
    });
  });

  it("--project overrides the positional list", async () => {
    await seedWorkflow(`
maestro:
  active_states:
    - queued
  terminal_states:
    - done
`);

    await expect(
      resolveTasksOptions("positional/1", {
        workflow: "/repo/WORKFLOW.md",
        project: "flagged/42"
      }, fs)
    ).resolves.toMatchObject({
      owner: "flagged",
      number: 42
    });
  });

  it("rejects project numbers that are not plain decimal integers", async () => {
    await seedWorkflow(`
maestro:
  active_states:
    - queued
  terminal_states:
    - done
`);

    for (const project of ["acme/1e2", "acme/0x10", "acme/12.0"]) {
      await expect(
        resolveTasksOptions(project, {
          workflow: "/repo/WORKFLOW.md"
        }, fs)
      ).rejects.toMatchObject({
        code: "invalid_project"
      });
    }
  });

  it("throws missing_workflow when WORKFLOW.md does not exist", async () => {
    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md"
      }, fs)
    ).rejects.toMatchObject({
      code: "missing_workflow"
    });
  });

  it("does not treat inherited workflow read codes as missing workflows", async () => {
    const readError = new Error("workflow read denied");
    vi.spyOn(fs, "lookup").mockRejectedValueOnce(readError);

    await withObjectPrototypeCode("ENOENT", async () => {
      await expect(
        resolveTasksOptions("acme/12", {
          workflow: "/repo/WORKFLOW.md"
        }, fs)
      ).rejects.toBe(readError);
    });
  });

  it("does not read inherited top-level tasks configuration", async () => {
    await seedWorkflow(`
maestro:
  active_states:
    - queued
  terminal_states:
    - done
`);

    await withObjectPrototypeProperties(
      {
        tasks: {
          repo: "polluted/repo",
          auth: { token: "polluted-token" }
        }
      },
      async () => {
        await expect(
          resolveTasksOptions("acme/12", {
            workflow: "/repo/WORKFLOW.md"
          }, fs)
        ).resolves.toEqual({
          owner: "acme",
          number: 12,
          requiredStates: ["queued", "done"],
          workflowPath: "/repo/WORKFLOW.md"
        });
      }
    );
  });

  it("does not read inherited legacy workflow states", async () => {
    await seedWorkflow(`
tasks:
  repo: frontmatter/repo
`);

    await withObjectPrototypeProperties(
      {
        active_states: ["polluted"],
        terminal_states: ["done"]
      },
      async () => {
        await expect(
          resolveTasksOptions("acme/12", {
            workflow: "/repo/WORKFLOW.md"
          }, fs)
        ).rejects.toMatchObject({
          code: "missing_required_states"
        });
      }
    );
  });

  it("does not resolve inherited task backend paths", async () => {
    await seedWorkflow(`
tasks:
  type: gh-issues
  repo: octo/repo
states:
  Todo:
    prompt: Run it
  Done:
    terminal: true
`);

    await withObjectPrototypeProperties({ path: "./polluted.yml" }, async () => {
      const resolved = await resolveWorkflowTasksOptions({
        workflow: "/repo/WORKFLOW.md"
      }, fs);

      expect(resolved.taskListOptions).toEqual({
        type: "gh-issues",
        repo: "octo/repo"
      });
      expect(Object.hasOwn(resolved.taskListOptions, "path")).toBe(false);
    });
  });

  it("throws missing_required_states when no source defines states", async () => {
    await seedWorkflow(`
tasks:
  repo: frontmatter/repo
`);

    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md"
      }, fs)
    ).rejects.toMatchObject({
      code: "missing_required_states"
    });
  });

  it("throws missing_required_states when --states has no states", async () => {
    await seedWorkflow(`
maestro:
  active_states:
    - queued
  terminal_states:
    - done
`);

    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md",
        states: " , "
      }, fs)
    ).rejects.toMatchObject({
      code: "missing_required_states"
    });
  });

  it("trims --repo before overriding the frontmatter repo", async () => {
    await seedWorkflow(`
maestro:
  active_states:
    - queued
  terminal_states:
    - done
tasks:
  repo: frontmatter/repo
`);

    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md",
        repo: " flag/repo "
      }, fs)
    ).resolves.toMatchObject({
      repo: "flag/repo"
    });
  });

  it("uses TasksOptionsError for missing required states", async () => {
    await seedWorkflow("{}");

    await expect(
      resolveTasksOptions("acme/12", {
        workflow: "/repo/WORKFLOW.md"
      }, fs)
    ).rejects.toBeInstanceOf(TasksOptionsError);
  });
});
