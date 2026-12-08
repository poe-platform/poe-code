import { vi } from "vitest";
import { MemoryFileSystem, readFuseFileStream, statFusePath } from "@poe-code/safe-fs/core";

/** Native in-memory publication and independently owned staged output sinks. */
export async function saveFixture() {
  const volume = new MemoryFileSystem();
  await volume.mkdir("/work");
  await volume.writeFile("/work/keep", new TextEncoder().encode("unrelated"));
  await volume.writeFile("/work/output", new TextEncoder().encode("previous"));
  const core = volume.fuse!;
  const fs = {
    ...core,
    publish: vi.fn(core.publish!.bind(core)),
    lookup: vi.fn(core.lookup.bind(core)),
    getattr: vi.fn(core.getattr.bind(core)),
    access: vi.fn(core.access.bind(core)),
    forget: vi.fn(core.forget.bind(core))
  };
  const stat = (path: string) => statFusePath(fs, path, { followFinal: false });
  const vfs = { filesystem: fs, open: vi.fn((path: string) => readFuseFileStream(fs, path)) };
  const events: string[] = [];
  const staged = {
    write: vi.fn(async (chunk: Uint8Array) => { events.push("write"); await volume.appendFile("/work/stage", chunk); }),
    close: vi.fn(async () => { events.push("close"); }),
    commit: vi.fn(async () => { events.push("commit"); await volume.rename("/work/stage", "/work/output"); }),
    abort: vi.fn(async () => { events.push("abort"); await volume.rm("/work/stage", { force: true }); })
  };
  const sink = { stage: vi.fn(async (_signal?: AbortSignal) => {
    events.push("stage"); await volume.writeFile("/work/stage", new Uint8Array(), { flag: "wx" }); return staged;
  }) };
  const bytes = (path = "/work/output") => volume.readFile(path);
  return { volume, fs, stat, vfs, sink, staged, events, bytes };
}
