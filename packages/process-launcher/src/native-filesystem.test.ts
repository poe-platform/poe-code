import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createLogWriter, createStateStore, listManagedProcesses } from "./index.js";
import type { ProcessState } from "./types.js";
const state: ProcessState = {
  id: "service", pid: null, status: "stopped", runtime: "host", restartCount: 0,
  lastExitCode: null, lastStartedAt: null, lastStoppedAt: null, command: "echo", args: []
};
it("persists and removes managed state through a native filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const store = createStateStore("/state", fs);
    await store.write(state.id, state);
    expect(await store.read(state.id)).toEqual(state);
    expect(await store.list()).toEqual([state]);
    await store.remove(state.id);
    expect(await store.list()).toEqual([]);
  } finally { await fs.destroy(); }
});
it("appends, rotates and tails native logs", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const logs = createLogWriter("/logs", 2, fs);
    await logs.write("old", "stdout"); await logs.rotate(); await logs.write("new", "stdout");
    expect(await logs.tail("stdout")).toEqual(["new"]);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/logs/stdout.1.log"))).toBe("old\n");
    logs.close();
  } finally { await fs.destroy(); }
});
it("lists native managed state without retiring the borrowed core", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const store = createStateStore("/state", fs);
    await store.write(state.id, state);
    expect(await listManagedProcesses({ baseDir: "/state", fs })).toEqual([{ spec: null, state, daemonPid: null }]);
    expect((await fs.getattr(fs.root)).type).toBe("directory");
  } finally { await fs.destroy(); }
});
it("resolves relative launcher directories from the host working directory", async () => {
  const fs = createMemoryFuseFileSystem();
  const base = "relative-managed-state";
  try {
    await createStateStore(base, fs).write(state.id, state);
    await createLogWriter(`${base}/${state.id}/logs`, 1, fs).write("line", "stdout");
    expect(new TextDecoder().decode(await readFuseFile(fs, `${process.cwd()}/${base}/${state.id}/logs/stdout.log`))).toBe("line\n");
    expect(await listManagedProcesses({ baseDir: base, fs })).toEqual([{ spec: null, state, daemonPid: null }]);
  } finally { await fs.destroy(); }
});
