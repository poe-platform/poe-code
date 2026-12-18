import { expect, it } from "vitest";
import { openFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMcpFileSystem, createMcpfsCommand } from "./index.js";
import { fixture } from "./fixture.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const server = { name: "a", url: "https://a/mcp", tools: [{ name: "e", inputSchema: { type: "object" as const, properties: { value: { type: "string" } }, required: ["value"] } }] };
const source = '{"value":"é"}'.padEnd(64);
const input = encoder.encode(source);

it.each([0, 4, 5])("admits tool input with %i bytes of spare capacity", async spare => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch, limits: { maxInputBytes: input.length + spare } });
  const tool = await openFuseFile(fs, "/a/tools/e", { flag: "r" });
  try {
    const output = await fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", input);
    expect(JSON.parse(decoder.decode(output))).toMatchObject({ content: [{ type: "text", text: "é" }] });
    expect(f.calls.filter(call => call.method === "tools/call")).toMatchObject([{ host: "a", method: "tools/call", params: { name: "e", arguments: { value: "é" } } }]);
  } finally { await tool.release(); await fs.destroy(); }
});

it("rejects tool input one UTF-8 byte over the limit before contacting the server", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch, limits: { maxInputBytes: input.length - 1 } });
  const tool = await openFuseFile(fs, "/a/tools/e", { flag: "r" });
  try {
    await expect(fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", input)).rejects.toMatchObject({ code: "EFBIG" });
    expect(f.calls).toEqual([]);
  } finally { await tool.release(); await fs.destroy(); }
});

it("validates a two-byte object but preserves the transport envelope limit", async () => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ ...server, tools: [{ name: "e", inputSchema: { type: "object" } }] }], fetch: f.fetch, limits: { maxInputBytes: 2 } });
  const tool = await openFuseFile(fs, "/a/tools/e", { flag: "r" });
  try {
    await expect(fs.ioctl!(tool.ino, tool.fh, "mcpfs/call", encoder.encode("{}"))).rejects.toMatchObject({ code: "EIO", cause: { message: "MCP tool input byte limit exceeded" } });
    expect(f.calls).toEqual([]);
  } finally { await tool.release(); await fs.destroy(); }
});

it.each(["argument", "stdin", "inline"])("counts original %s input without synthetic parser flags", async mode => {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [server], fetch: f.fetch });
  const value = mode === "inline" ? "--é" : "é";
  const json = JSON.stringify({ value });
  const carrier = createCommandArguments(mode === "argument" ? ["e", json] : mode === "inline" ? ["e", `--value=${value}`] : ["e"]);
  const maxInputBytes = carrier.args.reduce((size, arg) => size + encoder.encode(arg).length, 0) + (mode === "stdin" ? encoder.encode(json).length : 0);
  try {
    for (const extra of [0, 1]) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const status = await createMcpfsCommand({ limits: { maxInputBytes: maxInputBytes - extra } }).execute({
        command: "mcpfs", args: carrier.args, argumentValues: carrier, fs, cwd: "/a/tools", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(mode === "stdin" ? json : ""),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      expect(status.exitCode).toBe(extra);
      expect(Buffer.concat(stdout).toString()).toBe(extra ? "" : value);
      expect(Buffer.concat(stderr).toString()).toBe(extra ? "mcpfs: MCP input byte limit exceeded\n" : "");
    }
    expect(f.calls.filter(call => call.method === "tools/call")).toHaveLength(1);
  } finally { await fs.destroy(); }
});
