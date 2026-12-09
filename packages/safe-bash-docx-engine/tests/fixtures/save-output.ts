import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, readFuseFileStream, removeFusePath, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { vi, onTestFinished } from "vitest";

/** Native in-memory publication and independently owned staged output sinks. */
export async function saveFixture() {
  const backing = createMemoryFuseFileSystem();
  onTestFinished(() => backing.destroy());
  await mkdirFusePath(backing, "/work");
  await writeFuseFile(backing, "/work/keep", new TextEncoder().encode("unrelated"));
  await writeFuseFile(backing, "/work/output", new TextEncoder().encode("previous"));
  const fs = {
    ...backing,
    publish: vi.fn(backing.publish!.bind(backing)),
    lookup: vi.fn(backing.lookup.bind(backing)),
    getattr: vi.fn(backing.getattr.bind(backing)),
    access: vi.fn(backing.access.bind(backing)),
    forget: vi.fn(backing.forget.bind(backing))
  };
  const stat = (path: string) => statFusePath(fs, path, { followFinal: false });
  const vfs = { filesystem: fs, open: vi.fn((path: string) => readFuseFileStream(fs, path)) };
  const events: string[] = [];
  const staged = {
    write: vi.fn(async (chunk: Uint8Array) => { events.push("write"); await writeFuseFile(backing, "/work/stage", chunk, { flag: "a" }); }),
    close: vi.fn(async () => { events.push("close"); }),
    commit: vi.fn(async () => { events.push("commit"); await renameFusePath(backing, "/work/stage", "/work/output"); }),
    abort: vi.fn(async () => { events.push("abort"); await removeFusePath(backing, "/work/stage", { force: true }); })
  };
  const sink = { stage: vi.fn(async (_signal?: AbortSignal) => {
    events.push("stage"); await writeFuseFile(backing, "/work/stage", new Uint8Array(), { flag: "wx" }); return staged;
  }) };
  const bytes = (path = "/work/output") => readFuseFile(backing, path);
  return { backing, fs, stat, vfs, sink, staged, events, bytes };
}
