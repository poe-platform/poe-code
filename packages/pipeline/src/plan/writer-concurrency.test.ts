import { createFs, readText, directoryNames } from "../../../../tests/helpers/fuse-filesystem.js";
import { writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { describe, expect, it, vi } from "vitest";
import { writeTaskStatus } from "./writer.js";
import { parsePlan } from "./parser.js";
const planPath = "/repo/plan.md";
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture(steps = false) {
  const content = [
    "---",
    "kind: pipeline",
    "version: 1",
    "tasks:",
    "  - id: first",
    "    title: First",
    "    prompt: first",
    ...(steps
      ? ["    status:", "      implement: open", "      test: open"]
      : ["    status: open"]),
    "  - id: second",
    "    title: Second",
    "    prompt: second",
    "    status: open",
    "---",
    "",
    "Keep this body."
  ].join("\n");
  const raw = await createFs({ [planPath]: content });
  return { raw, content, fs: raw };
}
describe("pipeline status transactions", () => {
  it.each(["different tasks", "different steps", "normalized path aliases"])(
    "preserves concurrent updates for %s",
    async (scenario) => {
      const setup = await fixture(scenario === "different steps");
      const firstWrite = deferred();
      const release = deferred();
      let temporaryWrites = 0;
      const fs: FuseFileSystem = {
        ...setup.fs,
        async write(ino, fh, offset, data, options) {
          {
            temporaryWrites += 1;
            if (temporaryWrites === 1) {
              firstWrite.resolve();
              await release.promise;
            }
          }
          return setup.fs.write!(ino, fh, offset, data, options);
        }
      };
      const first = writeTaskStatus({
        fs,
        planPath,
        taskId: "first",
        status: "done",
        ...(scenario === "different steps" ? { stepName: "implement" } : {})
      });
      let second: Promise<void> | undefined;
      try {
        await firstWrite.promise;
        second = writeTaskStatus({
          fs: { ...fs },
          planPath: scenario === "normalized path aliases" ? "/repo/../repo/plan.md" : planPath,
          taskId: scenario === "different steps" ? "first" : "second",
          status: "done",
          ...(scenario === "different steps" ? { stepName: "test" } : {})
        });
        await new Promise(setImmediate);
        expect(temporaryWrites).toBe(1);
        release.resolve();
        await Promise.all([first, second]);
        const content = (await readText(setup.raw, planPath)) as string;
        const plan = parsePlan(content, {
          availableSteps: { implement: { prompt: "implement" }, test: { prompt: "test" } }
        });
        expect(plan.tasks[0]?.status).toEqual(
          scenario === "different steps" ? { implement: "done", test: "done" } : "done"
        );
        expect(plan.tasks[1]?.status).toBe(scenario === "different steps" ? "open" : "done");
        expect(content).toContain("Keep this body.");
        expect(await directoryNames(setup.raw, "/repo")).toEqual(["plan.md"]);
      } finally {
        release.resolve();
        await Promise.allSettled([first, second]);
      }
    }
  );
  it.each(["write", "rename"])(
    "releases the status transaction after a %s failure",
    async (stage) => {
      const setup = await fixture();
      const failure = new Error(`status ${stage} failed`);
      const fs: FuseFileSystem = {
        ...setup.fs,
        async write(ino, fh, offset, data, options) {
          if (stage === "write") throw failure;
          return setup.fs.write!(ino, fh, offset, data, options);
        },
        async rename(...args) {
          if (stage === "rename") throw failure;
          return setup.fs.rename!(...args);
        }
      };
      await expect(writeTaskStatus({ fs, planPath, taskId: "first", status: "done" })).rejects.toBe(
        failure
      );
      expect(await readText(setup.raw, planPath)).toBe(setup.content);
      expect(await directoryNames(setup.raw, "/repo")).toEqual(["plan.md"]);
      await writeTaskStatus({ fs: setup.fs, planPath, taskId: "second", status: "done" });
      expect(
        parsePlan((await readText(setup.raw, planPath)) as string).tasks.map((task) => task.status)
      ).toEqual(["open", "done"]);
    }
  );
  it("allows status transactions for different plans to overlap", async () => {
    const setup = await fixture();
    await writeFuseFile(setup.raw, "/repo/other.md", new TextEncoder().encode(setup.content));
    const release = deferred();
    const writes = vi.fn(async () => {
      await release.promise;
    });
    const fs: FuseFileSystem = {
      ...setup.fs,
      async write(ino, fh, offset, data, options) {
        await writes();
        return setup.fs.write!(ino, fh, offset, data, options);
      }
    };
    const operations = [planPath, "/repo/other.md"].map((file) =>
      writeTaskStatus({ fs, planPath: file, taskId: "first", status: "done" })
    );
    try {
      await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(2));
      release.resolve();
      await Promise.all(operations);
      expect((await directoryNames(setup.raw, "/repo")).sort()).toEqual(["other.md", "plan.md"]);
    } finally {
      release.resolve();
      await Promise.allSettled(operations);
    }
  });
});
