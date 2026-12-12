import { createFs, readText } from "../../testing/filesystem.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { statFusePath, symlinkFusePath, readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import { defineGroup } from "toolcraft";
import { createCommandTestHarness, fakeService, type RunResult } from "toolcraft/testing";
import { describe, expect, it, vi } from "vitest";
import { parseSuperintendentDoc } from "../document/parse.js";
import { completeCommand, createCompleteCommand } from "./complete.js";

const targetPath = "/repo/docs/plans/feature.md";
const root = defineGroup({ name: "test", children: [completeCommand] });

const document = `---
kind: superintendent
version: 1
builder:
  agent: claude-code
  prompt: |
    Work on {{plan.path}}
superintendent:
  agent: claude-code
  prompt: |
    Review {{builder.summary}}
owner:
  agent: claude-code
  prompt: |
    Review {{superintendent.summary}}
status:
  state: review
  round: 2
  review_turn: 3
---
# Plan

## Task Board

- [ ] Keep this task open
- [x] Already done
`;

const documentWithReason = `---
kind: superintendent
version: 1
builder:
  agent: claude-code
  prompt: |
    Work on {{plan.path}}
superintendent:
  agent: claude-code
  prompt: |
    Review {{builder.summary}}
owner:
  agent: claude-code
  prompt: |
    Review {{superintendent.summary}}
status:
  state: review
  round: 2
  review_turn: 3
  reason: stale override
---
# Plan

## Task Board

- [ ] Keep this task open
- [x] Already done
`;

type CompleteResult = {
  path: string;
  state: "completed";
  reason?: string;
  dryRun?: true;
};

async function withObjectPrototypeCode<T>(code: string, callback: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, "code");
  Object.defineProperty(Object.prototype, "code", {
    configurable: true,
    value: code,
    writable: true
  });

  try {
    return await callback();
  } finally {
    if (descriptor) {
      Object.defineProperty(Object.prototype, "code", descriptor);
    } else {
      delete (Object.prototype as { code?: unknown }).code;
    }
  }
}

async function runComplete(
  options: {
    content?: string;
    params?: Record<string, unknown>;
    fs?: FuseFileSystem;
  } = {}
): Promise<{
  harness: ReturnType<typeof createCommandTestHarness>;
  result: RunResult<CompleteResult>;
  updatedContent: string;
}> {
  const fs = options.fs ?? (await createFs({ [targetPath]: options.content ?? document }));
  const command = createCompleteCommand({ fs, cwd: "/repo", homeDir: "/home/test" });
  const harness = createCommandTestHarness(defineGroup({ name: "test", children: [command] }));
  const result = await harness.run<CompleteResult>(["complete"], {
    path: targetPath,
    ...options.params
  });

  return {
    harness,
    result,
    updatedContent: await readText(fs, targetPath).catch(() => "")
  };
}

describe("superintendent complete command", () => {
  it("sets state to completed", async () => {
    const { result, updatedContent } = await runComplete();
    const updated = parseSuperintendentDoc(targetPath, updatedContent);

    expect(result.ok).toBe(true);
    expect(updated.frontmatter.status).toEqual({
      state: "completed",
      round: 2,
      review_turn: 3
    });
  });

  it("preserves the existing task board without rewriting tasks", async () => {
    const { updatedContent } = await runComplete();
    const updated = parseSuperintendentDoc(targetPath, updatedContent);
    const original = parseSuperintendentDoc(targetPath, document);

    expect(updated.body).toBe(original.body);
  });

  it("accepts an optional reason", async () => {
    const { result, updatedContent } = await runComplete({
      params: { reason: "operator override" }
    });

    expect(updatedContent).toContain("reason: operator override");
    expect(result.value).toEqual({
      path: targetPath,
      state: "completed",
      reason: "operator override"
    });
  });

  it("removes an existing reason when no reason is provided", async () => {
    const { updatedContent } = await runComplete({ content: documentWithReason });

    expect(updatedContent).not.toContain("reason:");
  });

  it("previews completion without writing during dry run", async () => {
    const fs = await createFs({ [targetPath]: document });
    const create = vi.spyOn(fs, "create");
    const { result } = await runComplete({
      fs,
      params: { reason: "operator override", dryRun: true }
    });
    expect(create).not.toHaveBeenCalled();
    expect(await readText(fs, targetPath)).toBe(document);

    expect(result.fsChanges).toEqual([]);
    expect(result.value).toEqual({
      path: targetPath,
      state: "completed",
      reason: "operator override",
      dryRun: true
    });
  });

  it("rejects invalid params before invoking injected services", async () => {
    const service = fakeService({ execute: () => "unused" });
    const harness = createCommandTestHarness(root, {
      fs: { [targetPath]: document },
      services: { service }
    });

    const result = await harness.run(["complete"], { path: 42 });

    expect(result.ok).toBe(false);
    expect(result.failedAt).toBe("params");
    expect(result.timeline).toEqual([]);
    expect(service.calls).toEqual([]);
  });

  it("rejects a symlinked document path before writing", async () => {
    const fs = await createFs({ "/outside/plan.md": document, "/repo/docs/plans/.keep": "" });
    await symlinkFusePath(fs, "/outside/plan.md", targetPath);
    const { result } = await runComplete({ fs });

    expect(result.failedAt).toBe("handler");
    expect(result.error).toHaveProperty("message", expect.stringMatching(/symbolic link/i));
    expect(result.fsChanges).toEqual([]);
  });

  it("reports a domain not-found error for missing documents", async () => {
    const fs = await createFs();
    const harness = createCommandTestHarness(
      defineGroup({
        name: "test",
        children: [createCompleteCommand({ fs, cwd: "/repo", homeDir: "/home/test" })]
      })
    );
    const result = await harness.run(["complete"], {
      path: "docs/plans/missing.md",
      dryRun: true
    });

    expect(result.failedAt).toBe("handler");
    expect(result.error).toHaveProperty(
      "message",
      "Superintendent document not found: /repo/docs/plans/missing.md"
    );
    expect(result.fsChanges).toEqual([]);
  });

  it("does not follow a preexisting legacy temp path symlink", async () => {
    const outsidePath = "/outside/target.md";
    const fs = await createFs({
      [targetPath]: document,
      [outsidePath]: "outside stays unchanged\n"
    });
    await symlinkFusePath(fs, outsidePath, `${targetPath}.tmp`);
    const { result } = await runComplete({ fs });
    expect(result.ok).toBe(true);
    expect(await readText(fs, outsidePath)).toBe("outside stays unchanged\n");
    expect((await statFusePath(fs, targetPath, { followFinal: false })).type).toBe("file");
    expect(await readText(fs, targetPath)).toContain("state: completed");
  });

  it("does not remove a colliding completion temp symlink it did not create", async () => {
    const outsidePath = "/outside/target.md";
    const fs = await createFs({
      [targetPath]: document,
      [outsidePath]: "outside stays unchanged\n"
    });
    const create = fs.create!.bind(fs);
    let temporaryPath: string | undefined;
    vi.spyOn(fs, "create").mockImplementation(async (parent, name, options) => {
      const filename = new TextDecoder().decode(name);
      if (!temporaryPath && filename.startsWith("feature.md.") && filename.endsWith(".tmp")) {
        temporaryPath = `/repo/docs/plans/${filename}`;
        await symlinkFusePath(fs, outsidePath, temporaryPath);
      }
      return create(parent, name, options);
    });
    const { result } = await runComplete({ fs });
    expect(result.failedAt).toBe("handler");
    expect(result.error).toHaveProperty("code", "EEXIST");
    expect(temporaryPath).toBeDefined();
    expect(await readText(fs, outsidePath)).toBe("outside stays unchanged\n");
    expect((await statFusePath(fs, temporaryPath!, { followFinal: false })).type).toBe("symlink");
    expect(await readText(fs, targetPath)).toBe(document);
  });

  it("preserves the document when completion persistence fails", async () => {
    const fs = await createFs({ [targetPath]: document });
    const write = fs.write!.bind(fs);
    vi.spyOn(fs, "write").mockImplementation(async (ino, handle, offset, bytes, options) => {
      await write(ino, handle, offset, bytes.slice(0, 12), options);
      throw new Error("disk full");
    });
    const { result } = await withObjectPrototypeCode("EEXIST", () => runComplete({ fs }));
    expect(result.failedAt).toBe("handler");
    expect(result.error).toHaveProperty("message", "disk full");
    expect(await readText(fs, targetPath)).toBe(document);
    expect(
      (await readFuseDirectory(fs, "/repo/docs/plans")).map((entry) =>
        new TextDecoder().decode(entry.name)
      )
    ).toEqual(["feature.md"]);
  });
});
