import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createRemoteMcpManagementCommand } from "./management.js";
import { accessRemoteMcpResources } from "./resources.js";
import { authenticateRemoteMcpServer } from "./authentication.js";
import { importRemoteMcpAuthentication } from "./credential-import.js";
import { resetRemoteMcpAuthentication } from "./credential-reset.js";
import { resolveRemoteMcpArtifact } from "./artifact.js";

vi.mock("./resources.js", async original => ({ ...await original<object>(), accessRemoteMcpResources: vi.fn(async () => ({})) }));
vi.mock("./authentication.js", () => ({ authenticateRemoteMcpServer: vi.fn(async () => ({ name: "catalog", url: "https://catalog.example/mcp" })) }));
vi.mock("./credential-import.js", () => ({ importRemoteMcpAuthentication: vi.fn(async () => ({ name: "catalog", imported: true })) }));
vi.mock("./credential-reset.js", () => ({ resetRemoteMcpAuthentication: vi.fn(async () => ({ name: "catalog", reset: true })) }));
vi.mock("./artifact.js", () => ({ resolveRemoteMcpArtifact: vi.fn(async () => ({})) }));

it.each([" ", "="])("retains all management host ceilings with %j CLI values", async separator => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.json", new TextEncoder().encode("{}"));
  const context: CommandContext = { command: "mcp", args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const command = createRemoteMcpManagementCommand([
    { name: "catalog", url: "https://catalog.example/mcp", tools: [] }
  ], {
    resources: { maxInputBytes: 200, requestTimeoutMs: 100, maxResponseBytes: 300 },
    authentication: { requestTimeoutMs: 100, maxResponseBytes: 300 },
    credentialImport: { requestTimeoutMs: 100, timeoutMs: 200, maxImportBytes: 300 },
    reset: { timeoutMs: 100 },
    generation: { maxTools: 5, maxConfigurationBytes: 1000, maxArtifactBytes: 2000,
      schema: { requestTimeoutMs: 100, maxPages: 2, maxTools: 3, maxResponseBytes: 300 } }
  });
  const flag = (name: string) => separator === " " ? [name, "10000"] : [`${name}=10000`];
  try {
    expect((await command.execute({ ...context, args: ["resource", "catalog", ...flag("--timeout-ms"), ...flag("--max-response-bytes"), ...flag("--max-input-bytes")] })).exitCode).toBe(0);
    expect(accessRemoteMcpResources).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ requestTimeoutMs: 100, maxResponseBytes: 300, maxInputBytes: 200 }));
    expect((await command.execute({ ...context, args: ["auth", "catalog", ...flag("--timeout-ms"), ...flag("--max-response-bytes")] })).exitCode).toBe(0);
    expect(authenticateRemoteMcpServer).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ requestTimeoutMs: 100, maxResponseBytes: 300 }));
    const deadline = vi.spyOn(AbortSignal, "timeout");
    try {
      expect((await command.execute({ ...context, args: ["import", "catalog", "--file", "/input.json", ...flag("--timeout-ms"), ...flag("--lock-timeout-ms"), ...flag("--max-import-bytes")] })).exitCode).toBe(0);
      expect(deadline).toHaveBeenCalledWith(100);
      expect(importRemoteMcpAuthentication).toHaveBeenLastCalledWith(expect.anything(), "{}", expect.objectContaining({ requestTimeoutMs: 100, timeoutMs: 200, maxImportBytes: 300 }));
    } finally { deadline.mockRestore(); }
    expect((await command.execute({ ...context, args: ["reset", "catalog", ...flag("--timeout-ms")] })).exitCode).toBe(0);
    expect(resetRemoteMcpAuthentication).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ timeoutMs: 100 }));
    expect((await command.execute({ ...context, args: ["generate", ...["--timeout-ms", "--max-pages", "--max-tools", "--max-response-bytes", "--max-configuration-bytes", "--max-artifact-bytes"].flatMap(flag)] })).exitCode).toBe(0);
    expect(resolveRemoteMcpArtifact).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ maxTools: 5, maxConfigurationBytes: 1000, maxArtifactBytes: 2000,
      schema: expect.objectContaining({ requestTimeoutMs: 100, maxPages: 2, maxTools: 3, maxResponseBytes: 300 }) }), expect.objectContaining({ registerCleanup: expect.any(Function) }));
  } finally { await fs.destroy?.(); }
});

it("imports with an unlimited host deadline without creating a timer", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.json", new TextEncoder().encode("{}"));
  const context: CommandContext = { command: "mcp", args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const command = createRemoteMcpManagementCommand([
    { name: "catalog", url: "https://catalog.example/mcp", tools: [] }
  ], { credentialImport: { requestTimeoutMs: Infinity } });
  const deadline = vi.spyOn(AbortSignal, "timeout");
  try {
    expect((await command.execute({ ...context, args: ["import", "catalog", "--file", "/input.json"] })).exitCode).toBe(0);
    expect(deadline).not.toHaveBeenCalled();
    expect(importRemoteMcpAuthentication).toHaveBeenLastCalledWith(expect.anything(), "{}", expect.objectContaining({ requestTimeoutMs: Infinity, signal: expect.any(AbortSignal) }));
  } finally { deadline.mockRestore(); await fs.destroy?.(); }
});
