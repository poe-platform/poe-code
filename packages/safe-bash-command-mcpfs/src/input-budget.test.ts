import { expect, it, vi } from "vitest";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createMcpFileSystem, createMcpfsCommand } from "./index.js";
import { fixture } from "./fixture.js";

it.each(["argv", "stdin", "invalid JSON"])("preserves input admission and cleanup for %s", async phase => {
  const remote = fixture();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: remote.fetch });
  const release = vi.spyOn(fs, "release"), forget = vi.spyOn(fs, "forget");
  const stdout = vi.fn(), stderr = vi.fn();
  const reason = Object.assign(new Error("owning input budget denied"), {
    name: "BudgetExceededError", code: "ERR_BUDGET_EXCEEDED"
  });
  let chunks = 0, stopped = false;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      for (const text of ['{"value":', '"x"', '}']) {
        chunks++;
        yield new TextEncoder().encode(text);
      }
    } finally { stopped = true; }
  } };
  const carrier = createCommandArguments(["/a/tools/echo"]);
  const admitted: number[] = [];
  const context: CommandContext = {
    command: "mcpfs", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
    signal: new AbortController().signal,
    stdin: phase === "invalid JSON" ? toByteSource("{") : stdin,
    stdout: { write: stdout }, stderr: { write: stderr },
    inputBudget: { maxBytes: Infinity, check(bytes) {
      admitted.push(bytes);
      if (phase === "argv" || phase === "stdin" && chunks === 2) throw reason;
    } }
  };
  try {
    const result = createMcpfsCommand().execute(context);
    if (phase === "invalid JSON") {
      await expect(result).resolves.toEqual({ exitCode: 1 });
      expect(stderr).toHaveBeenCalledOnce();
    } else {
      await expect(result).rejects.toBe(reason);
      expect(stderr).not.toHaveBeenCalled();
    }
    expect(stdout).not.toHaveBeenCalled();
    expect(remote.calls.some(call => call.method === "tools/call")).toBe(false);
    if (phase === "argv") {
      expect(admitted).toEqual([13]);
      expect(remote.calls).toEqual([]);
      expect(chunks).toBe(0);
      expect(release).not.toHaveBeenCalled();
    } else {
      expect(release).toHaveBeenCalledOnce();
      expect(forget).toHaveBeenCalled();
      if (phase === "stdin") {
        expect(admitted).toEqual([13, 22, 25]);
        expect(chunks).toBe(2);
        expect(stopped).toBe(true);
      }
    }
  } finally { await fs.destroy(); }
});
