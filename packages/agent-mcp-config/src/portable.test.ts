import { build } from "esbuild";
import { readText } from "../../../tests/helpers/config-filesystem.js";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/core";

async function loadPortableRuntime(entry = "./index.ts") {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    write: false,
    metafile: true,
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "runtime",
    logLevel: "silent"
  });
  expect(Object.keys(result.metafile.inputs).filter(
    input => input.startsWith("packages/") && !input.startsWith("packages/agent-mcp-config/")
  )).toEqual([]);
  return runInNewContext(`${result.outputFiles[0].text}; runtime`, {
    crypto: globalThis.crypto,
    Error,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout
  });
}

describe("portable MCP configuration", () => {
  it("configures idempotently and preserves conflicting servers without Node built-ins", async () => {
    const runtime = await loadPortableRuntime();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/home/agent", { recursive: true });
    await writeFuseFile(fs, "/home/agent/.claude.json", new TextEncoder().encode("{}"));
    const options = { fs, homeDir: "/home/agent", platform: "linux" };
    const server = {
      name: "tools",
      config: { transport: "stdio", command: "tools", args: ["serve"], env: { A: "a", B: "b" } }
    };
    await runtime.configure("claude-code", server, options);
    const before = await readText(fs, "/home/agent/.claude.json");
    await runtime.configure(
      "claude-code",
      {
        ...server,
        config: { ...server.config, env: { B: "b", A: "a" } }
      },
      options
    );
    expect(await readText(fs, "/home/agent/.claude.json")).toBe(before);
    await expect(
      runtime.configure(
        "claude-code",
        {
          ...server,
          config: { ...server.config, args: ["different"] }
        },
        options
      )
    ).rejects.toThrow("different configuration");
    await runtime.unconfigure("claude-code", server, options);
    expect(JSON.parse(await readText(fs, "/home/agent/.claude.json"))).toEqual({});
  });
});
