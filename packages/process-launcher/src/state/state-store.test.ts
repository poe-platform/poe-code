import { symlinkFusePath, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { onTestFinished } from "vitest";
import { readFuseFile, mkdirFusePath, writeFuseFile, readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";

import path from "node:path";
import { createStateStore } from "./state-store.js";
import type { ProcessState } from "../types.js";
async function withObjectPrototypeProperties<T>(properties: Record<string, unknown>, callback: () => Promise<T> | T): Promise<T> {
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(properties)) {
        originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
        Object.defineProperty(Object.prototype, key, {
            configurable: true,
            value,
            writable: true
        });
    }
    try {
        return await callback();
    }
    finally {
        for (const [key, descriptor] of originals) {
            if (descriptor === undefined) {
                delete (Object.prototype as Record<string, unknown>)[key];
            }
            else {
                Object.defineProperty(Object.prototype, key, descriptor);
            }
        }
    }
}
function createMemFs(): FuseFileSystem { const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); return fs; }
function createProcessState(id: string, overrides: Partial<ProcessState> = {}): ProcessState {
    return {
        id,
        pid: 1234,
        status: "running",
        runtime: "host",
        restartCount: 0,
        lastExitCode: null,
        lastStartedAt: "2026-04-02T12:00:00.000Z",
        lastStoppedAt: null,
        command: "npm",
        args: ["run", "dev"],
        ...overrides
    };
}
describe("createStateStore", () => {
    it("write() creates directory and state.json", async () => {
        const fs = createMemFs();
        const stateDir = "/state";
        const store = createStateStore(stateDir, fs);
        const state = createProcessState("alpha");
        await store.write(state.id, state);
        await expect(readFuseFile(fs, path.join(stateDir, state.id, "state.json")).then(bytes => new TextDecoder().decode(bytes))).resolves.toBe(`${JSON.stringify(state, null, 2)}\n`);
    });
    it("read() returns written state", async () => {
        const fs = createMemFs();
        const stateDir = "/state";
        const store = createStateStore(stateDir, fs);
        const state = createProcessState("alpha");
        await store.write(state.id, state);
        await expect(store.read(state.id)).resolves.toEqual(state);
    });
    it("rejects persisted null process state documents", async () => {
        const fs = createMemFs();
        const store = createStateStore("/state", fs);
        await mkdirFusePath(fs, "/state/alpha", { recursive: true });
        await writeFuseFile(fs, "/state/alpha/state.json", new TextEncoder().encode("null\n"));
        await expect(store.read("alpha")).rejects.toThrow("Invalid process state document: alpha");
        await expect(store.list()).rejects.toThrow("Invalid process state document: alpha");
    });
    it("rejects impossible numeric process state values", async () => {
        const invalidStates: ProcessState[] = [
            createProcessState("negative-restart", { restartCount: -1 }),
            createProcessState("fractional-restart", { restartCount: 1.5 }),
            createProcessState("fractional-pid", { pid: 12.5 }),
            createProcessState("invalid-exit-code", { lastExitCode: 1.5, pid: null, status: "crashed" })
        ];
        const fs = createMemFs();
        const store = createStateStore("/state", fs);
        for (const state of invalidStates) {
            await mkdirFusePath(fs, `/state/${state.id}`, { recursive: true });
            await writeFuseFile(fs, `/state/${state.id}/state.json`, new TextEncoder().encode(`${JSON.stringify(state)}\n`));
            await expect(store.read(state.id)).rejects.toThrow(`Invalid process state document: ${state.id}`);
        }
    });
    it("read() returns null for non-existent id", async () => {
        const store = createStateStore("/state", createMemFs());
        await expect(store.read("missing")).resolves.toBeNull();
    });
    it("list() returns all written states", async () => {
        const fs = createMemFs();
        const stateDir = "/state";
        const store = createStateStore(stateDir, fs);
        const alpha = createProcessState("alpha");
        const beta = createProcessState("beta", {
            pid: 5678,
            status: "stopped",
            lastStoppedAt: "2026-04-02T13:00:00.000Z"
        });
        await store.write(alpha.id, alpha);
        await store.write(beta.id, beta);
        await expect(store.list()).resolves.toEqual([alpha, beta]);
    });
    it("list() returns empty array when stateDir is empty", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/state", { recursive: true });
        const store = createStateStore("/state", fs);
        await expect(store.list()).resolves.toEqual([]);
    });
    it("does not treat inherited not-found codes as missing state directories", async () => {
      const baseFs=createMemFs();await mkdirFusePath(baseFs,"/state");
      const fs={...baseFs,readdir:async()=>{throw new Error("state directory read denied");}};
      await withObjectPrototypeProperties({code:"ENOENT"},async()=>{
        await expect(createStateStore("/state",fs).list()).rejects.toThrow("state directory read denied");
      });
    });
    it("list() skips directories without state.json", async () => {
        const fs = createMemFs();
        const stateDir = "/state";
        const store = createStateStore(stateDir, fs);
        const state = createProcessState("alpha");
        await store.write(state.id, state);
        await mkdirFusePath(fs, path.join(stateDir, "orphan"), { recursive: true });
        await expect(store.list()).resolves.toEqual([state]);
    });
    it("list() works when destructured from the store", async () => {
        const fs = createMemFs();
        const store = createStateStore("/state", fs);
        const state = createProcessState("alpha");
        await store.write(state.id, state);
        const { list } = store;
        await expect(list()).resolves.toEqual([state]);
    });
    it("remove() deletes the process directory", async () => {
        const fs = createMemFs();
        const stateDir = "/state";
        const store = createStateStore(stateDir, fs);
        const state = createProcessState("alpha");
        await store.write(state.id, state);
        await store.remove(state.id);
        await expect(readFuseFile(fs, path.join(stateDir, state.id, "state.json")).then(bytes => new TextDecoder().decode(bytes))).rejects.toThrow();
        await expect(store.read(state.id)).resolves.toBeNull();
    });
    it("remove() deletes nested log files recursively", async () => {
        const fs = createMemFs();
        const stateDir = "/state";
        const store = createStateStore(stateDir, fs);
        const state = createProcessState("alpha");
        const logsDir = path.join(stateDir, state.id, "logs");
        await store.write(state.id, state);
        await mkdirFusePath(fs, logsDir, { recursive: true });
        await writeFuseFile(fs, path.join(logsDir, "stdout.log"), new TextEncoder().encode("hello\n"));
        await writeFuseFile(fs, path.join(logsDir, "stderr.1.log"), new TextEncoder().encode("oops\n"));
        await store.remove(state.id);
        await expect(readFuseDirectory(fs, path.join(stateDir, state.id)).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).rejects.toThrow();
    });
    it("remove() commits state removal before best-effort directory cleanup", async () => {
      const base=createMemFs(),store=createStateStore("/state",base),state=createProcessState("alpha");
      await store.write(state.id,state);
      const fs={...base,rmdir:async()=>{throw new Error("simulated final directory removal failure");}};
      await createStateStore("/state",fs).remove(state.id);
      expect(await store.read(state.id)).toBeNull();expect(await store.list()).toEqual([]);
      expect((await readFuseDirectory(base,"/state")).map(e=>new TextDecoder().decode(e.name))).toEqual([expect.stringMatching(/^\.state-removed-/)]);
    });

    it("remove() is safe to call for non-existent id", async () => {
        const store = createStateStore("/state", createMemFs());
        await expect(store.remove("missing")).resolves.toBeUndefined();
    });
    it("write() overwrites existing state", async () => {
        const fs = createMemFs();
        const stateDir = "/state";
        const store = createStateStore(stateDir, fs);
        const initial = createProcessState("alpha");
        const updated = createProcessState("alpha", {
            pid: null,
            status: "crashed",
            restartCount: 2,
            lastExitCode: 1,
            lastStoppedAt: "2026-04-02T12:10:00.000Z"
        });
        await store.write(initial.id, initial);
        await store.write(updated.id, updated);
        await expect(store.read(updated.id)).resolves.toEqual(updated);
    });
    it("rejects reads and writes through a symlinked state file", async () => {
        const fs = createMemFs();
        const outside = createProcessState("alpha", { status: "stopped" });
        const updated = createProcessState("alpha", { status: "running", pid: 123 });
        await mkdirFusePath(fs, "/state/alpha", { recursive: true });
        await mkdirFusePath(fs, "/outside", { recursive: true });
        await writeFuseFile(fs, "/outside/state.json", new TextEncoder().encode(`${JSON.stringify(outside)}\n`));
        await symlinkFusePath(fs, "/outside/state.json", "/state/alpha/state.json");
        const store = createStateStore("/state", fs);
        await expect(store.read("alpha")).rejects.toThrow("symbolic link");
        await expect(store.write("alpha", updated)).rejects.toThrow("symbolic link");
        await expect(readFuseFile(fs, "/outside/state.json").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe(`${JSON.stringify(outside)}\n`);
    });
    it("does not follow a preexisting legacy temporary state symlink", async () => {
        const fs = createMemFs();
        const updated = createProcessState("alpha", { status: "running", pid: 123 });
        await mkdirFusePath(fs, "/state/alpha", { recursive: true });
        await mkdirFusePath(fs, "/outside", { recursive: true });
        await writeFuseFile(fs, "/outside/state.json.tmp", new TextEncoder().encode("outside-state\n"));
        await symlinkFusePath(fs, "/outside/state.json.tmp", "/state/alpha/state.json.tmp");
        const store = createStateStore("/state", fs);
        await store.write("alpha", updated);
        await expect(readFuseFile(fs, "/outside/state.json.tmp").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("outside-state\n");
        await expect(store.read("alpha")).resolves.toEqual(updated);
    });
    it("does not remove a colliding temporary state symlink it did not create", async () => {
      const base=createMemFs(),state=createProcessState("alpha");let temporaryPath="";
      await mkdirFusePath(base,"/state/alpha",{recursive:true});await mkdirFusePath(base,"/outside");
      await writeFuseFile(base,"/outside/state",new TextEncoder().encode("outside"));
      const fs:FuseFileSystem={...base,create:async(parent,name,options)=>{
        temporaryPath="/state/alpha/"+new TextDecoder().decode(name);
        await symlinkFusePath(base,"/outside/state",temporaryPath);
        return base.create!(parent,name,options);
      }};
      await expect(createStateStore("/state",fs).write("alpha",state)).rejects.toMatchObject({code:"EEXIST"});
      expect((await statFusePath(base,temporaryPath,{followFinal:false})).type).toBe("symlink");
      expect(new TextDecoder().decode(await readFuseFile(base,"/outside/state"))).toBe("outside");
      expect(await createStateStore("/state",base).read("alpha")).toBeNull();
    });
    it("removes partial temporary state files when write errors only inherit existing-path codes", async () => {
      const base=createMemFs(),state=createProcessState("alpha");
      const fs:FuseFileSystem={...base,write:async(ino,fh,offset,bytes,options)=>{
        await base.write!(ino,fh,offset,bytes.subarray(0,1),options);throw new Error("state temp denied");
      }};
      await withObjectPrototypeProperties({code:"EEXIST"},async()=>{
        await expect(createStateStore("/state",fs).write("alpha",state)).rejects.toThrow("state temp denied");
      });
      expect(await readFuseDirectory(base,"/state/alpha")).toEqual([]);
    });
    it("rejects removals through a symlinked process directory", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/outside/alpha", { recursive: true });
        await writeFuseFile(fs, "/outside/alpha/state.json", new TextEncoder().encode(`${JSON.stringify(createProcessState("alpha"))}\n`));
        await mkdirFusePath(fs, "/state", { recursive: true });
        await symlinkFusePath(fs, "/outside/alpha", "/state/alpha");
        await expect(createStateStore("/state", fs).remove("alpha")).rejects.toThrow("symbolic link");
        await expect(readFuseFile(fs, "/outside/alpha/state.json").then(bytes => new TextDecoder().decode(bytes))).resolves.toContain('"id":"alpha"');
    });
    it("rejects removals through a symlinked state directory", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/outside/alpha", { recursive: true });
        await writeFuseFile(fs, "/outside/alpha/state.json", new TextEncoder().encode(`${JSON.stringify(createProcessState("alpha"))}\n`));
        await symlinkFusePath(fs, "/outside", "/state");
        await expect(createStateStore("/state", fs).remove("alpha")).rejects.toThrow("symbolic link");
        await expect(readFuseFile(fs, "/outside/alpha/state.json").then(bytes => new TextDecoder().decode(bytes))).resolves.toContain('"id":"alpha"');
    });
    it("rejects path traversal ids for all state operations", async () => {
        const fs = createMemFs();
        const store = createStateStore("/state", fs);
        const escaped = createProcessState("../outside");
        await expect(store.write(escaped.id, escaped)).rejects.toThrow(/process id/i);
        await expect(store.read(escaped.id)).rejects.toThrow(/process id/i);
        await expect(store.remove(escaped.id)).rejects.toThrow(/process id/i);
        await expect(readFuseFile(fs, "/outside/state.json").then(bytes => new TextDecoder().decode(bytes))).rejects.toThrow();
    });
    it("rejects control and surrounding whitespace ids for all state operations", async () => {
        const fs = createMemFs();
        const store = createStateStore("/state", fs);
        const unsafeIds = ["alpha\nbeta", " alpha", "alpha ", "\t"];
        for (const id of unsafeIds) {
            const state = createProcessState(id);
            await expect(store.write(id, state)).rejects.toThrow(/process id/i);
            await expect(store.read(id)).rejects.toThrow(/process id/i);
            await expect(store.remove(id)).rejects.toThrow(/process id/i);
        }
    });
    it("preserves existing state if an updated write fails", async () => {
      const base=createMemFs(),initial=createProcessState("alpha"),store=createStateStore("/state",base);
      await store.write("alpha",initial);
      const fs:FuseFileSystem={...base,write:async(ino,fh,offset,bytes,options)=>{
        await base.write!(ino,fh,offset,bytes.subarray(0,1),options);throw new Error("state disk full");
      }};
      await expect(createStateStore("/state",fs).write("alpha",{...initial,status:"crashed"})).rejects.toThrow("state disk full");
      expect(await store.read("alpha")).toEqual(initial);
      expect((await readFuseDirectory(base,"/state/alpha")).map(e=>new TextDecoder().decode(e.name))).toEqual(["state.json"]);
    });
});
