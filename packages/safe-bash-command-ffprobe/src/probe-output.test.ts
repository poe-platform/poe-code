import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts/command";
import { writeProbeOutput } from "./probe-output.js";

it("preserves split Unicode and backpressure after complete output admission", async () => {
  const fs = createMemoryFuseFileSystem(), received: Uint8Array[] = [];
  let release!: () => void, entered!: () => void, complete = false;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const firstWrite = new Promise<void>(resolve => { entered = resolve; });
  function* parts() {
    yield "x".repeat(65535); yield "\ud83d"; yield "\ude00é".repeat(2000); complete = true;
  }
  const context: CommandContext = { command: "ffprobe", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stderr: { async write() {} }, stdout: { async write(bytes) {
      expect(complete).toBe(true); expect(bytes.length).toBeLessThanOrEqual(16384); received.push(bytes);
      if (received.length === 1) { entered(); await pending; }
    } } };
  const running = writeProbeOutput(context, parts(), () => {});
  await firstWrite; await Promise.resolve(); expect(received).toHaveLength(1);
  release(); await running;
  const output = new Uint8Array(received.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0; for (const chunk of received) { output.set(chunk, offset); offset += chunk.length; }
  expect(output).toEqual(new TextEncoder().encode("x".repeat(65535) + "\ud83d" + "\ude00é".repeat(2000)));
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("cleans staged fragments when record enumeration fails before publication", async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error("record failed"); let writes = 0;
  const context: CommandContext = { command: "ffprobe", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stderr: { async write() {} }, stdout: { async write() { writes++; } } };
  function* parts() { yield "x".repeat(100000); throw reason; }
  await expect(writeProbeOutput(context, parts(), () => {})).rejects.toBe(reason);
  expect(writes).toBe(0); expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("admits encoding before allocation while retaining the source charge", async () => {
  const { MediaBudgetTracker } = await import("@poe-code/mp4-ast");
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 20 });
  let writes = 0, retired = false;
  const context: CommandContext = { command: "ffprobe", args: [], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stderr: { async write() {} }, stdout: { async write() { writes++; } } };
  async function* parts() {
    try { budget.allocateMemory(16); yield "abcdefgh"; }
    finally { retired = true; budget.releaseMemory(16); }
  }
  await expect(writeProbeOutput(context, parts(), () => {}, undefined, undefined, budget)).rejects.toThrow("maxMemoryBytes");
  expect(writes).toBe(0); expect(retired).toBe(true);
  expect(budget.getStats().currentMemoryBytes).toBe(0);
  expect(await readFuseDirectory(context.fs, "/")).toEqual([]);
});
