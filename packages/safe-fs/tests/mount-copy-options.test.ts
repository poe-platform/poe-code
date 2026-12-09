import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { readFuseFile, readFuseFileStream, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";

async function setup() {
  const reader = createMemoryFuseFileSystem(), writer = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("payload");
  await writeFuseFile(reader, "/source", bytes, { mode: 0o640 });
  const create = vi.fn(writer.create!.bind(writer));
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false },
    { path: "/source", core: reader, readOnly: false }, { path: "/target", core: { ...writer, create }, readOnly: false }]);
  return { reader, writer, bytes, fs, create, async close() { await fs.destroy(); await reader.destroy(); await writer.destroy(); await root.destroy(); } };
}

for (const flag of ["w", "wx"] as const) it(`streams across mounts with ${flag} and source mode`, async () => {
  const { fs, writer, bytes, create, close } = await setup();
  try {
    const signal = new AbortController().signal;
    const source = await statFusePath(fs, "/source/source");
    await writeFuseFile(fs, "/target/copy", readFuseFileStream(fs, "/source/source", { signal }), { flag, mode: source.mode! & 0o777, signal });
    expect(await readFuseFile(writer, "/copy")).toEqual(bytes);
    expect((await statFusePath(writer, "/copy")).mode! & 0o777).toBe(0o640);
    expect(create.mock.calls[0]?.[2]).toMatchObject({ flag, mode: 0o640, signal });
  } finally { await close(); }
});

it("exclusive streaming refuses an existing destination without reading the source", async () => {
  const { fs, writer, create, close } = await setup();
  try {
    await writeFuseFile(writer, "/copy", Uint8Array.of(9));
    let acquired = false;
    const source = (async function* () { acquired = true; yield Uint8Array.of(1); })();
    await expect(writeFuseFile(fs, "/target/copy", source, { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    expect(acquired).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(await readFuseFile(writer, "/copy")).toEqual(Uint8Array.of(9));
  } finally { await close(); }
});

it("exclusive creation preserves a target appearing during native create", async () => {
  const { fs, writer, create, close } = await setup();
  try {
    create.mockImplementationOnce(async (parent, name, options) => {
      await writeFuseFile(writer, "/copy", Uint8Array.of(9));
      return writer.create!(parent, name, options);
    });
    await expect(writeFuseFile(fs, "/target/copy", readFuseFileStream(fs, "/source/source"), { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFuseFile(writer, "/copy")).toEqual(Uint8Array.of(9));
  } finally { await close(); }
});

it("stream cancellation closes source and destination handles", async () => {
  const reader = createMemoryFuseFileSystem(), writer = createMemoryFuseFileSystem();
  await writeFuseFile(reader, "/source", Uint8Array.of(1));
  const controller = new AbortController(), reason = new Error("cancel transfer");
  const sourceRelease = vi.fn(reader.release.bind(reader)), destinationRelease = vi.fn(writer.release.bind(writer));
  const fs = createMountFuseFileSystem([{ path: "/", readOnly: false, core: { ...reader, release: sourceRelease,
    read: async (...args) => { const bytes = await reader.read(...args); controller.abort(reason); return bytes; },
  } }, { path: "/target", core: { ...writer, release: destinationRelease }, readOnly: false }]);
  try {
    await expect(writeFuseFile(fs, "/target/copy", readFuseFileStream(fs, "/source", { signal: controller.signal }), { signal: controller.signal })).rejects.toBe(reason);
    expect(sourceRelease).toHaveBeenCalledOnce(); expect(destinationRelease).toHaveBeenCalledOnce();
    expect(await readFuseFile(writer, "/copy")).toEqual(new Uint8Array());
  } finally { await fs.destroy(); await reader.destroy(); await writer.destroy(); }
});
