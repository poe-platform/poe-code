import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createMcpCommand } from "./management.js";
import { importRemoteMcpAuthentication } from "./credential-import.js";

vi.mock("./credential-import.js", () => ({
  importRemoteMcpAuthentication: vi.fn(async () => ({ name: "catalog", imported: true }))
}));

let context: CommandContext;
beforeEach(() => {
  vi.clearAllMocks();
  context = {
    command: "mcp", args: ["import", "catalog"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource("{}"), stdout: { write: vi.fn() }, stderr: { write: vi.fn() }
  };
});
afterEach(async () => { await context.fs.destroy?.(); });

const servers = [{ name: "catalog", url: "https://catalog.example/mcp", auth: { type: "oauth" as const, clientMode: "dynamic" as const }, tools: [] }];

it.each([
  { args: [], chunks: ["{}"] },
  { args: ["--file", "-"], chunks: ["{}"] },
  { args: [], chunks: ["{", "}"] }
])("checks cumulative import bytes and closes rejected stdin: %j", async ({ args, chunks }) => {
  const reason = Object.assign(new Error("shell input budget"), { code: "ERR_BUDGET_EXCEEDED" });
  const check = vi.fn((total: number) => { if (total > 1) throw reason; });
  const next = vi.fn(async () => chunks.length
    ? { done: false as const, value: new TextEncoder().encode(chunks.shift()!) }
    : { done: true as const, value: undefined });
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  await expect(createMcpCommand({ servers }).execute({ ...context,
    args: [...context.args, ...args], inputBudget: { maxBytes: 1, check },
    stdin: { [Symbol.asyncIterator]: () => ({ next, return: close }) }
  })).rejects.toBe(reason);
  expect(check).toHaveBeenLastCalledWith(2);
  expect(next).toHaveBeenCalledTimes(check.mock.calls.length);
  expect(close).toHaveBeenCalledOnce();
  expect(importRemoteMcpAuthentication).not.toHaveBeenCalled();
  expect(context.stderr.write).not.toHaveBeenCalled();
});

it("checks virtual file input against the shell budget and releases its handle", async () => {
  await writeFuseFile(context.fs, "/credentials.json", new TextEncoder().encode("{}"));
  const release = vi.spyOn(context.fs, "release");
  const reason = Object.assign(new Error("shell input budget"), { name: "BudgetExceededError" });
  const check = vi.fn(() => { throw reason; });
  await expect(createMcpCommand({ servers }).execute({ ...context,
    args: [...context.args, "--file", "/credentials.json"], inputBudget: { maxBytes: 1, check }
  })).rejects.toBe(reason);
  expect(check).toHaveBeenCalledExactlyOnceWith(2);
  expect(release).toHaveBeenCalledOnce();
  expect(importRemoteMcpAuthentication).not.toHaveBeenCalled();
});

it("preserves a budget error thrown by the input iterator", async () => {
  const reason = Object.assign(new Error("shell input budget"), { code: "ERR_BUDGET_EXCEEDED" });
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  await expect(createMcpCommand({ servers }).execute({ ...context,
    stdin: { [Symbol.asyncIterator]: () => ({ next: async () => { throw reason; }, return: close }) }
  })).rejects.toBe(reason);
  expect(close).toHaveBeenCalledOnce();
  expect(importRemoteMcpAuthentication).not.toHaveBeenCalled();
});

it.each([{ args: [] }, { args: ["--file", "-"] }, { args: ["--file", "/credentials.json"] }])("imports admitted credentials once: %j", async ({ args }) => {
  await writeFuseFile(context.fs, "/credentials.json", new TextEncoder().encode("{}"));
  const check = vi.fn();
  expect(await createMcpCommand({ servers }).execute({ ...context,
    args: [...context.args, ...args], inputBudget: { maxBytes: 2, check }
  })).toEqual({ exitCode: 0 });
  expect(check).toHaveBeenCalledExactlyOnceWith(2);
  expect(importRemoteMcpAuthentication).toHaveBeenCalledExactlyOnceWith(expect.anything(), "{}", expect.anything());
});

it.each([
  { credentialImport: { maxImportBytes: 1 } },
  { maxInputBytes: 16 }
])("retains the command's additional input ceilings: %j", async options => {
  const check = vi.fn();
  const close = vi.fn();
  const stdin = (async function* () {
    try { yield new Uint8Array(17).fill(32); throw new Error("read beyond limit"); }
    finally { close(); }
  })();
  expect(await createMcpCommand({ servers, ...options }).execute({ ...context, stdin,
    inputBudget: { maxBytes: 100, check }
  })).toEqual({ exitCode: 1 });
  expect(check).toHaveBeenCalledExactlyOnceWith(17);
  expect(close).toHaveBeenCalledOnce();
  expect(importRemoteMcpAuthentication).not.toHaveBeenCalled();
});

it("closes partially collected input on cancellation and preserves the reason", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel credential import");
  const close = vi.fn();
  const check = vi.fn();
  const stdin = (async function* () {
    try { yield new TextEncoder().encode("{"); controller.abort(reason); yield new TextEncoder().encode("}"); }
    finally { close(); }
  })();
  await expect(createMcpCommand({ servers }).execute({ ...context, stdin,
    signal: controller.signal, inputBudget: { maxBytes: 2, check }
  })).rejects.toBe(reason);
  expect(check).toHaveBeenCalledExactlyOnceWith(1);
  expect(close).toHaveBeenCalledOnce();
  expect(importRemoteMcpAuthentication).not.toHaveBeenCalled();
});
