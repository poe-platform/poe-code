import { afterEach, expect, it, vi } from "vitest";
import { openFuseFile } from "@poe-code/safe-fs/core";
import { callRemoteMcpTool } from "safe-bash-command-mcp";
import { createMcpFileSystem } from "./index.js";
import { encoder } from "./paths.js";

vi.mock("safe-bash-command-mcp", async importOriginal => {
  const actual = await importOriginal<typeof import("safe-bash-command-mcp")>();
  return { ...actual, callRemoteMcpTool: vi.fn() };
});
afterEach(() => { vi.restoreAllMocks(); vi.mocked(callRemoteMcpTool).mockReset(); });

const server = { name: "a", url: "https://a/mcp", tools: [{ name: "echo", inputSchema: { type: "object" as const } }] };
const input = new TextEncoder().encode("{}");
const textEncoder = new TextEncoder();
const decoder = new TextDecoder();

it.each([
  { content: [{ type: "text" as const, text: "123456789" }] },
  { content: [{ type: "text" as const, text: 'é界😀\ud800x\udfff\n\t\b\r\f"\\\u0000' }], isError: true },
  { content: [], structuredContent: { 'é😀"\u0000': [null, true, false, 1.5, -2, { missing: undefined, value: "ok" }] } }
])("admits tool results before serialization: %j", async result => {
  const expected = JSON.stringify(result), size = textEncoder.encode(expected).length;
  for (const capacity of [0, 8, size - 1, size, Infinity]) {
    vi.mocked(callRemoteMcpTool).mockResolvedValue(result);
    const fs = createMcpFileSystem({ servers: [server], maxResponseBytes: 4096, limits: { maxOutputBytes: capacity } });
    const tool = await openFuseFile(fs, "/a/tools/echo", { flag: "r" });
    const encode = vi.spyOn(encoder, "encode");
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      const operation = fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", input);
      if (capacity < size) {
        await expect(operation).rejects.toMatchObject({ code: "EFBIG" });
        expect(encode).not.toHaveBeenCalled();
        expect(stringify.mock.calls.some(([value]) => value === result)).toBe(false);
      } else {
        expect(decoder.decode(await operation)).toBe(expected);
      }
      expect(callRemoteMcpTool).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ maxResponseBytes: 4096 }));
    } finally { vi.restoreAllMocks(); await tool.release(); await fs.destroy(); }
  }
});

it.each(["plain", 'é😀\ud800\n"\\\u0000'])("admits inspect metadata including nested schema strings: %s", async description => {
  const tool = { name: "echo", description, inputSchema: { type: "object" as const, description }, outputSchema: { type: "object" as const, description } };
  const expected = JSON.stringify({
    "user.mcp.server": "a", "user.mcp.name": "echo", "user.mcp.description": description,
    "user.mcp.input_schema": JSON.stringify(tool.inputSchema), "user.mcp.output_schema": JSON.stringify(tool.outputSchema), tool
  });
  const size = textEncoder.encode(expected).length;
  for (const capacity of [0, 8, size - 1, size]) {
    const fs = createMcpFileSystem({ servers: [{ ...server, tools: [tool] }], limits: { maxOutputBytes: capacity } });
    const opened = await openFuseFile(fs, "/a/tools/echo", { flag: "r" });
    const encode = vi.spyOn(encoder, "encode");
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      const operation = fs.ioctl!(opened.ino, opened.fh, "mcpfs/inspect", new Uint8Array());
      if (capacity < size) {
        await expect(operation).rejects.toMatchObject({ code: "EFBIG" });
        expect(encode).not.toHaveBeenCalled();
      } else expect(decoder.decode(await operation)).toBe(expected);
      expect(stringify.mock.results.every(result => result.type !== "return" || typeof result.value !== "string" || textEncoder.encode(result.value).length <= capacity)).toBe(true);
    } finally { vi.restoreAllMocks(); await opened.release(); await fs.destroy(); }
  }
});
