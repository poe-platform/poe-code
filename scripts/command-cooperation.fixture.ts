import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext, type CommandDefinition, type InvocationCleanup } from "safe-bash-contracts/command";


const encoder = new TextEncoder();
export function cooperationCases(cases: [string, () => CommandDefinition, string[], string, Record<string, string | Uint8Array>][]) {
for (const [name, factory, args, input, initial] of cases) for (const cancel of [false, true]) test(`${name} ${cancel ? "cancels at a turn" : "cooperates"} with frozen clocks and no setImmediate`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [path, value] of Object.entries(initial)) await writeFuseFile(fs, path, typeof value === "string" ? encoder.encode(value) : value);
  const createAnonymous = vi.spyOn(fs, "createAnonymous");
  const carrier = createCommandArguments(args);
  const controller = new AbortController();
  let stdout = "", stderr = "", turns = 0, writesAfterAbort = 0;
  const cleanups: InvocationCleanup[] = [];
  const context: CommandContext = { command: name, args: carrier.args, argumentValues: carrier, cwd: "/", env: { NAME: "hello" },
    signal: controller.signal, stdinIsDefault: false, registerCleanup(cleanup) { cleanups.push(cleanup); },
    stdin: { async *[Symbol.asyncIterator]() { yield encoder.encode(input); } },
    stdout: { async write(bytes: Uint8Array) { if (controller.signal.aborted) writesAfterAbort++; stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    fs
  };
  const timeout = globalThis.setTimeout;
  vi.stubGlobal("setImmediate", undefined);
  vi.stubGlobal("setTimeout", ((callback: (...values: unknown[]) => void, delay?: number, ...values: unknown[]) => {
    turns++;
    return timeout(() => {
      if (cancel) controller.abort(new Error("test cancellation"));
      callback(...values);
    }, delay);
  }) as typeof setTimeout);
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    if (cancel) {
      await expect(async () => factory().execute(context)).rejects.toThrow("test cancellation");
      expect(writesAfterAbort).toBe(0);
      return;
    }
    const result = await factory().execute(context);
    expect(result.exitCode, stderr).toBe(0);
    expect(turns, `${name}: stdout=${stdout.slice(0, 100)}`).toBeGreaterThanOrEqual(2);
    if (name === "htmlq") {
      expect(createAnonymous).toHaveBeenCalled();
      expect(stdout).toBe("<p>hello</p>\n".repeat(2000));
    }
  } finally {
    await Promise.all(cleanups.map(cleanup => cleanup()));
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    if (name === "htmlq") expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

}
