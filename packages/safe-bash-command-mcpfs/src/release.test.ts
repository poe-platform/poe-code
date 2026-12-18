import { expect, it, vi } from "vitest";
import { readFuseFile, resolveFusePath } from "@poe-code/safe-fs/core";
import { callRemoteMcpTool } from "safe-bash-command-mcp";
import { createMcpFileSystem } from "./index.js";

vi.mock("safe-bash-command-mcp", async importOriginal => ({
  ...await importOriginal<typeof import("safe-bash-command-mcp")>(),
  callRemoteMcpTool: vi.fn()
}));

const encoder = new TextEncoder();
const servers = [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", description: "Echo text", inputSchema: { type: "object" } }] }];
const input = encoder.encode('{"value":"x"}');
const result = { content: [{ type: "text" as const, text: "x" }] };

it("allows a tool callback to await release and retires its snapshot exactly once after completion", async () => {
  const probe = createMcpFileSystem({ servers });
  const maxOpenBytes = (await readFuseFile(probe, "/a/tools/echo")).length;
  await probe.destroy();
  const fs = createMcpFileSystem({ servers, requestTimeoutMs: Infinity, limits: {
    maxOpenBytes,
    maxConcurrentRequests: 1
  } });
  const tool = await resolveFusePath(fs, "/a/tools/echo");
  const fh = await fs.open(tool.ino);
  vi.mocked(callRemoteMcpTool).mockImplementationOnce(async () => {
    await fs.release(tool.ino, fh);
    await expect(fs.read(tool.ino, fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.ioctl!(tool.ino, fh, "mcpfs/call", input)).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.release(tool.ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.open(tool.ino)).rejects.toMatchObject({ code: "ENOSPC" });
    return result;
  });
  expect(JSON.parse(new TextDecoder().decode(await fs.ioctl!(tool.ino, fh, "mcpfs/call", input)))).toEqual(result);
  const replacement = await fs.open(tool.ino);
  await expect(fs.open(tool.ino)).rejects.toMatchObject({ code: "ENOSPC" });
  await fs.release(tool.ino, replacement);
  const next = await fs.open(tool.ino);
  await expect(fs.open(tool.ino)).rejects.toMatchObject({ code: "ENOSPC" });
  await fs.release(tool.ino, next);
  await tool.forget();
  await fs.destroy();
});

it.each([false, true])("destroy drains a released callback and shares its completion (failure: %s)", async fails => {
  const fs = createMcpFileSystem({ servers, requestTimeoutMs: Infinity });
  const tool = await resolveFusePath(fs, "/a/tools/echo");
  const fh = await fs.open(tool.ino);
  let released!: () => void, finish!: () => void;
  const releaseCompleted = new Promise<void>(resolve => { released = resolve; });
  const completion = new Promise<void>(resolve => { finish = resolve; });
  let callbackFinished = false;
  vi.mocked(callRemoteMcpTool).mockImplementationOnce(async () => {
    await fs.release(tool.ino, fh);
    released();
    await completion;
    callbackFinished = true;
    if (fails) throw new Error("tool failed");
    return result;
  });
  const call = fs.ioctl!(tool.ino, fh, "mcpfs/call", input);
  const checked = fails ? expect(call).rejects.toMatchObject({ code: "EBADF" }) : expect(call).resolves.toEqual(encoder.encode(JSON.stringify(result)));
  await releaseCompleted;
  const destruction = fs.destroy();
  expect(fs.destroy()).toBe(destruction);
  let destroyed = false;
  void destruction.then(() => { destroyed = true; });
  await expect(fs.read(tool.ino, fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
  expect(destroyed).toBe(false);
  expect(callbackFinished).toBe(false);
  finish();
  await checked;
  await destruction;
  expect(callbackFinished).toBe(true);
  expect(fs.destroy()).toBe(destruction);
});
