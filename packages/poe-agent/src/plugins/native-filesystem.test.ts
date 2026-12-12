import { describe, expect, it } from "vitest";
import { createFs, readText } from "../../../../tests/helpers/config-filesystem.js";
import { readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import filesPlugin from "./poe-agent-plugin-files.js";
import memoryPlugin from "./poe-agent-plugin-memory.js";
import auditLog from "./poe-agent-plugin-audit-log.js";
import { createTranscriptWriter } from "../runtime/transcript.js";

const context = { signal: new AbortController().signal, fork: async () => { throw new Error("unused"); }, spawn: async () => { throw new Error("unused"); } };
describe("native plugin filesystem inputs", () => {
  it("reads and replaces files on the supplied core", async () => {
    const fs = await createFs({ "/workspace/file": "before" });
    const plugin = filesPlugin({ fs, cwd: "/workspace" });
    const tools = plugin.tools as { name: string; call(args: unknown, ctx: typeof context): Promise<unknown> }[];
    expect(await tools.find(tool => tool.name === "read_file")!.call({ path: "file" }, context)).toBe("before");
    await tools.find(tool => tool.name === "edit_file")!.call({ path: "file", command: "overwrite", file_text: "after" }, context);
    expect(await readText(fs, "/workspace/file")).toBe("after");
    expect(await readFuseDirectory(fs, "/workspace")).toHaveLength(1);
  });
  it("loads memory from the supplied core", async () => {
    const fs = await createFs({ "/workspace/AGENTS.md": "native rules" });
    const plugin = memoryPlugin({ fs, cwd: "/workspace", homeDir: "/home/test" });
    expect((await plugin.prompt!({ userPrompt: "hello", system: "base" }))!.system).toContain("native rules");
  });
  it("writes audit records and transcripts on the supplied core", async () => {
    const fs = await createFs({ "/logs/audit": "" });
    const plugin = auditLog("/logs/audit", fs);
    await plugin.hooks!.postToolUse!({ tool: "read_file" } as never);
    expect(await readText(fs, "/logs/audit")).toContain("read_file");
    const writer = createTranscriptWriter({ fs, logPath: "/logs/transcript" });
    await writer.write({ type: "message.delta", content: "hello" });
    expect(await readText(fs, "/logs/transcript")).toContain("hello");
    await writer.close();
  });
});

it("never publishes a partial create when the core has no cleanup receipts", async () => {
  const memory = await createFs({ "/workspace/existing": "kept" });
  const failure = new Error("write failed");
  const fs = { ...memory,
    getattr: async (...args: Parameters<typeof memory.getattr>) => ({ ...await memory.getattr(...args), treeCleanup: false as const }),
    write: async (...args: Parameters<NonNullable<typeof memory.write>>) => {
      await memory.write!(...args);
      throw failure;
    }
  };
  const tools = filesPlugin({ fs, cwd: "/workspace" }).tools as { name: string; call(args: unknown): Promise<unknown> }[];
  await expect(tools.find(tool => tool.name === "edit_file")!.call({ command: "create", path: "new", file_text: "partial" })).rejects.toBe(failure);
  expect((await readFuseDirectory(memory, "/workspace")).map(entry => new TextDecoder().decode(entry.name))).not.toContain("new");
});

it("preserves write errors when retiring retained parents also fails", async () => {
  const memory = await createFs({ "/workspace/file": "before" });
  const failure = new Error("write failed");
  let failed = false;
  const fs = { ...memory,
    write: async () => { failed = true; throw failure; },
    forget: async (...args: Parameters<typeof memory.forget>) => {
      await memory.forget(...args);
      if (failed) throw new Error("forget failed");
    }
  };
  const tools = filesPlugin({ fs, cwd: "/workspace" }).tools as { name: string; call(args: unknown): Promise<unknown> }[];
  await expect(tools.find(tool => tool.name === "edit_file")!.call({ command: "overwrite", path: "file", file_text: "after" })).rejects.toBe(failure);
  expect(await readText(memory, "/workspace/file")).toBe("before");
});
