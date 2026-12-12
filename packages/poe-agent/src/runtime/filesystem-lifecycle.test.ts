import { agent } from "../agent.js";
import { toAcpModelResponse } from "../testing/model-response.js";
import { mkdirFusePath, readFuseFile } from "@poe-platform/safe-fs/core";
import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { createResolvedAgentConfig } from "./config.js";
import { createRunContext } from "./run-context.js";
import { openRealFuseFileSystem } from "#agent-platform";

vi.mock("#agent-platform", async importOriginal => ({
  ...await importOriginal<typeof import("#agent-platform")>(),
  openRealFuseFileSystem: vi.fn(async () => createMemoryFuseFileSystem())
}));

describe("native agent filesystem ownership", () => {
  it("defers host acquisition until a run and closes it after plugin disposal", async () => {
    const config = createResolvedAgentConfig();
    expect(config.fs).toBeUndefined();
    const fs = createMemoryFuseFileSystem();
    const order: string[] = [];
    const destroy = vi.spyOn(fs, "destroy").mockImplementation(async () => { order.push("filesystem"); });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    const context = await createRunContext(config);
    expect(context.runtime.customFs).toBe(false);
    expect(context.runtime.fs).toBe(fs);
    context.registerDisposeHook(() => { order.push("plugin"); });
    await context.dispose();
    await context.dispose();
    expect(order).toEqual(["plugin", "filesystem"]);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("borrows injected native filesystems", async () => {
    const fs = createMemoryFuseFileSystem();
    const destroy = vi.spyOn(fs, "destroy");
    const context = await createRunContext({ fs, cwd: "/workspace" });
    expect(context.runtime.customFs).toBe(true);
    await context.dispose();
    expect(destroy).not.toHaveBeenCalled();
    await fs.destroy();
  });

  it("closes an acquired host when context construction fails", async () => {
    const fs = createMemoryFuseFileSystem();
    const destroy = vi.spyOn(fs, "destroy");
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    await expect(createRunContext({ activeSkills: [null as unknown as string] })).rejects.toThrow();
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("closes the owned filesystem even when plugin cleanup needs retrying", async () => {
    const fs = createMemoryFuseFileSystem();
    const destroy = vi.spyOn(fs, "destroy");
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    const context = await createRunContext({ logger: { error() {} } });
    const cleanup = vi.fn().mockRejectedValueOnce(new Error("retry cleanup")).mockResolvedValue(undefined);
    context.registerDisposeHook(cleanup);
    await expect(context.dispose()).rejects.toThrow("RunContext disposal failed");
    expect(destroy).toHaveBeenCalledOnce();
    await context.dispose();
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it.each(["hook", "logger"])("preserves %s failure while attempting owned close", async failure => {
    const fs = createMemoryFuseFileSystem();
    const hookError = new Error("hook failed"), loggerError = new Error("logger failed");
    const destroy = vi.spyOn(fs, "destroy").mockRejectedValueOnce(new Error("close failed"));
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    const context = await createRunContext({ logger: { error() { if (failure === "logger") throw loggerError; } } });
    const hook = vi.fn().mockRejectedValueOnce(hookError).mockResolvedValue(undefined);
    context.registerDisposeHook(hook);
    if (failure === "logger") await expect(context.dispose()).rejects.toBe(loggerError);
    else await expect(context.dispose()).rejects.toMatchObject({ errors: [hookError] });
    expect(destroy).toHaveBeenCalledOnce();
    await context.dispose();
    expect(destroy).toHaveBeenCalledTimes(2);
    expect(hook).toHaveBeenCalledTimes(2);
  });

  it("concurrent disposal waits for the same filesystem close", async () => {
    const fs = createMemoryFuseFileSystem();
    let finish!: () => void;
    const closing = new Promise<void>(resolve => { finish = resolve; });
    const destroy = vi.spyOn(fs, "destroy").mockReturnValue(closing);
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    const context = await createRunContext();
    const first = context.dispose();
    let secondFinished = false;
    const second = context.dispose().then(() => { secondFinished = true; });
    await Promise.resolve();
    expect(secondFinished).toBe(false);
    finish();
    await Promise.all([first, second]);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("finishes host transcripts before closing their filesystem", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/workspace", { recursive: true });
    let transcript = "";
    const release = fs.destroy.bind(fs);
    const destroy = vi.spyOn(fs, "destroy");
    destroy.mockImplementation(async () => {
      transcript = new TextDecoder().decode(await readFuseFile(fs, "/workspace/run.jsonl"));
      await release();
    });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    const result = await agent({ cwd: "/workspace" }).run("hello", {
      logPath: "/workspace/run.jsonl",
      acpModel: { complete: async () => toAcpModelResponse({ content: "done" }) }
    });
    expect(result.output).toBe("done");
    expect(transcript).toContain("done");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("preserves run setup failures when filesystem cleanup also fails", async () => {
    const fs = createMemoryFuseFileSystem();
    vi.spyOn(fs, "destroy").mockRejectedValue(new Error("secondary close"));
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    await expect(agent().run("hello", { maxIterations: 0 })).rejects.toThrow("maxIterations");
  });

});
