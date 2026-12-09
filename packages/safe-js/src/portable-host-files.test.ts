import { writeFuseFile, readFuseFile, readFuseDirectory, mkdirFusePath } from "@poe-code/safe-fs/core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { runHarness } from "./runner/run-harness.js";
import { runCli } from "./cli-runtime.js";
import { runExampleFile } from "./example-runner.js";
import { run } from "./run.js";
import { dump } from "./dump.js";
import { migrateSnapshotFile } from "./migration-file.js";
import { EventEmitter } from "node:events";
import { attachSignalDumpHandler } from "./runner/signal-dump.js";
import "./restore.js";
import "./snapshot/dump.js";
import "./lint/runtime-modules.js";
import "./modules/fs.js";
import "./modules/mcp.js";

it("runs a harness on a portable filesystem grant", async () => {
  const adapter = createMemoryFuseFileSystem();
  await writeFuseFile(adapter, "/value.ajs", new TextEncoder().encode("export default function () { return 42; }"));
  expect(await runHarness("/value.ajs", { adapter: adapter, modulesFor: () => ({}) })).toMatchObject({ok: true, returnValue: 42});
});

it("runs CLI files on a portable filesystem grant", async () => {
  const adapter = createMemoryFuseFileSystem();
  await writeFuseFile(adapter, "/value.ajs", new TextEncoder().encode("return 42;"));
  const output: string[] = [];
  const stream = {write: (value: string) => { output.push(value); }};
  expect(await runCli(["/value.ajs"], {adapter: adapter, cwd: "/", stdout: stream, stderr: stream}, "usage")).toBe(0);
  expect(output.join("")).toContain("42");
});

it("runs example files on a portable filesystem grant", async () => {
  const adapter = createMemoryFuseFileSystem();
  await writeFuseFile(adapter, "/value.md", new TextEncoder().encode("```js\nexport default function () { return 42; }\n```"));
  const output: string[] = [];
  const stream = {write: (value: string) => { output.push(value); }};
  expect(await runExampleFile("/value.md", {adapter: adapter, stdout: stream, stderr: stream})).toBe(0);
  expect(output.join("")).toContain("42");
});

it("publishes migrations exclusively through a portable filesystem", async () => {
  const adapter = createMemoryFuseFileSystem();
  const execution = run("return 1;");
  await execution;
  const encode = (value: string) => new TextEncoder().encode(value);
  await writeFuseFile(adapter, "/old.ajs", encode("return 1;"));
  await writeFuseFile(adapter, "/new.ajs", encode("return import.meta.migration.count;"));
  await writeFuseFile(adapter, "/old.json", encode(await dump(execution)));
  const options = {adapter: adapter, cwd: "/", snapshotPath: "old.json", sourcePath: "old.ajs"};
  const {inspection} = await migrateSnapshotFile({...options, inspect: true});
  await writeFuseFile(adapter, "/plan.json", encode(JSON.stringify({state: {count: 2}, reconciliation: {
    checkpointDigest: inspection.checkpointDigest, quiescent: true, calls: []
  }})));
  const publication = {...options, targetSourcePath: "new.ajs", planPath: "plan.json", outputPath: "next.json"};
  const unlink = vi.spyOn(adapter, "unlink").mockRejectedValue(new Error("conditional unlink unavailable"));
  expect((await migrateSnapshotFile(publication)).outputPath).toBe("/next.json");
  const published = await readFuseFile(adapter, "/next.json");
  const snapshot = JSON.parse(new TextDecoder().decode(published));
  expect((await run("return import.meta.migration.count;", {snapshot})).returnValue).toBe(2);
  await expect(migrateSnapshotFile(publication)).rejects.toMatchObject({code: "EEXIST"});
  expect(await readFuseFile(adapter, "/next.json")).toEqual(published);
  expect((await readFuseDirectory(adapter, "/")).some(entry => new TextDecoder().decode(entry.name).endsWith(".tmp"))).toBe(false);
  expect(unlink).not.toHaveBeenCalled();
});

it("writes signal snapshots through a portable filesystem", async () => {
  const adapter = createMemoryFuseFileSystem();
  const process = new EventEmitter();
  let complete!: () => void;
  const written = new Promise<void>(resolve => {complete = resolve;});
  const cleanup = attachSignalDumpHandler(new Promise(() => {}), {
    adapter: adapter, process, dumpPath: "/snapshots/value.json", dumpResult: async () => "checkpoint",
    stderr: {write() {}}, onSnapshot: complete, onError: error => {throw error;}
  });
  try {
    process.emit("SIGUSR1");
    await written;
    expect(new TextDecoder().decode(await readFuseFile(adapter, "/snapshots/value.json"))).toBe("checkpoint");
    expect((await readFuseDirectory(adapter, "/snapshots")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["value.json"]);
  } finally {cleanup();}
});

it("uses the CLI portable grant for rooted source imports", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/entry.ajs", new TextEncoder().encode('export {value} from "./value.ajs";'));
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 42;"));
  const output: string[] = [];
  const stream = {write: (value: string) => {output.push(value);}};
  expect(await runCli(["--source-type", "module", "--source-root", "/source", "/source/entry.ajs"],
    {adapter: adapter, cwd: "/", stdout: stream, stderr: stream}, "usage")).toBe(0);
  expect(output.join("")).toContain('"value":42');
});

it.each(["success", "execution", "entry"] as const)("releases the CLI source grant after %s even when disposal fails", async outcome => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  const source = outcome === "execution" ? "throw new Error('execution failed');" : "export const value = 42;";
  const filename = outcome === "entry" ? "/entry.ajs" : "/source/entry.ajs";
  await writeFuseFile(adapter, filename, new TextEncoder().encode(source));
  const core = adapter;
  const lookup = core.lookup.bind(core);
  let sourceInode: object | symbol | undefined;
  vi.spyOn(core, "lookup").mockImplementation(async (...args) => {
    const entry = await lookup(...args);
    if (new TextDecoder().decode(args[1]) === "source") sourceInode = entry.ino;
    return entry;
  });
  const forget = core.forget.bind(core);
  let rootForgotten = false;
  vi.spyOn(core, "forget").mockImplementation(async (...args) => {
    await forget(...args);
    if (args[0] === sourceInode) {
      rootForgotten = true;
      throw new Error("source disposal failed");
    }
  });
  // Read the entry through the legacy-neutral injected loader so this fault is
  // exclusive to the resolver's grant, not the CLI entry-file read.
  const output: string[] = [];
  const stream = {write: (value: string) => {output.push(value);}};
  expect(await runCli(["--source-type", "module", "--source-root", "/source", filename],
    {adapter: adapter, cwd: "/", stat: async () => ({isFile: () => true, isDirectory: () => false}), readFile: async () => source, stdout: stream, stderr: stream}, "usage")).toBe(1);
  expect(rootForgotten).toBe(true);
  expect(output.join("")).toContain(outcome === "success" ? "source disposal failed"
    : outcome === "execution" ? "execution failed" : "inside its granted root");
  if (outcome !== "success") expect(output.join("")).not.toContain("source disposal failed");
  expect(output.join("")).not.toContain('"ok":true');
});


it("does not acquire a CLI source grant when signal setup fails", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/entry.ajs", new TextEncoder().encode("export const value = 1;"));
  const forget = vi.spyOn(adapter, "forget");
  const process = new EventEmitter();
  vi.spyOn(process, "on").mockImplementation(() => {throw new Error("signal setup failed");});
  vi.spyOn(process, "off").mockImplementation(() => {throw new Error("signal cleanup failed");});
  const output: string[] = [];
  const stream = {write: (value: string) => {output.push(value);}};
  expect(await runCli(["--source-type", "module", "--source-root", "/source", "/source/entry.ajs"],
    {adapter: adapter, process, cwd: "/", stat: async () => ({isFile: () => true, isDirectory: () => false}), readFile: async () => "export const value = 1;", stdout: stream, stderr: stream}, "usage")).toBe(1);
  expect(forget).not.toHaveBeenCalled();
  expect(output.join("")).toContain("signal setup failed");
  expect(output.join("")).not.toContain("signal cleanup failed");
});


it.each(["read", "lookup", "rootLookup", "entryLookup"] as const)("returns SIGINT while a noncooperative source %s still owns its resources", async operation => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  const source = 'export {value} from "./value.ajs";';
  await writeFuseFile(adapter, "/source/entry.ajs", new TextEncoder().encode(source));
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  const process = new EventEmitter();
  let enter!: () => void;
  const entered = new Promise<void>(resolve => {enter = resolve;});
  let settle!: () => void;
  const stalled = new Promise<void>(resolve => {settle = resolve;});
  let finished!: () => void;
  const cleaned = new Promise<void>(resolve => {finished = resolve;});
  const core = adapter;
  const lookup = core.lookup.bind(core);
  let grant: object | symbol | undefined;
  let active = false;
  let seenSignal: AbortSignal | undefined;
  const forget = core.forget.bind(core);
  const forgotten = vi.spyOn(core, "forget").mockImplementation(async (...args) => {
    await forget(...args);
    if (active && args[0] === grant) finished();
  });
  const released = vi.spyOn(core, "release");
  const stalledName = operation === "rootLookup" ? "source" : operation === "entryLookup" ? "entry.ajs" : operation === "lookup" ? "value.ajs" : undefined;
  vi.spyOn(core, "lookup").mockImplementation(async (...args) => {
    const name = new TextDecoder().decode(args[1]);
    const entry = await lookup(...args);
    if (name === "source") grant = entry.ino;
    if (stalledName !== undefined && name === stalledName) {
      seenSignal = args[2]?.signal;
      active = true; forgotten.mockClear(); released.mockClear(); enter();
      await stalled;
    }
    return entry;
  });
  if (operation === "read") {
    const read = core.read.bind(core);
    vi.spyOn(core, "read").mockImplementationOnce(async (...args) => {
      active = true; forgotten.mockClear(); released.mockClear(); enter();
      await stalled;
      return read(...args);
    });
  }
  const output: string[] = [];
  const stream = {write: (value: string) => {output.push(value);}};
  const execution = runCli(["--source-type", "module", "--source-root", "/source", "/source/entry.ajs"],
    {adapter: adapter, process, cwd: "/", stat: async () => ({isFile: () => true, isDirectory: () => false}), readFile: async () => source, stdout: stream, stderr: stream}, "usage");
  let completed = false;
  void execution.then(() => {completed = true;});
  try {
    await entered;
    process.emit("SIGINT");
    if (operation !== "read") expect(seenSignal).toBeInstanceOf(AbortSignal);
    // Event-loop checkpoints, without an arbitrary timeout or releasing the stall.
    for (let i = 0; i < 5 && !completed; i++) await new Promise<void>(resolve => setImmediate(resolve));
    expect(completed).toBe(true);
    expect(await execution).toBe(130);
    expect(released).not.toHaveBeenCalled();
    expect(forgotten).not.toHaveBeenCalled();
    expect(output.join("")).not.toContain('"ok":true');
  } finally {settle(); await execution; await cleaned;}
  expect(released).toHaveBeenCalledTimes(operation === "read" ? 1 : 0);
});
