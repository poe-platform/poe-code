import { expect, it, vi } from "vitest";
import { createMemoryFileSystem, createNodeFsBridge, FsError } from "@poe-code/safe-fs";

it("passes a trusted read cap to the backend before materializing bytes", async () => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/large", new Uint8Array(1024));
  const read = vi.spyOn(adapter.fuse!, "read");
  const bridge = createNodeFsBridge(adapter, { readFileMaxBytes: 16 });
  await expect(bridge.readFile("/large", "utf8")).rejects.toMatchObject({ code: "EFBIG" });
  expect(read).not.toHaveBeenCalled();
});

it("refuses FUSE data exceeding the trusted cap before copy or decode", async () => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/large", Uint8Array.of(65));
  vi.spyOn(adapter.fuse!, "read").mockResolvedValue(new Uint8Array(17));
  await expect(createNodeFsBridge(adapter, { readFileMaxBytes: 16 }).readFile("/large", "hex"))
    .rejects.toMatchObject({ code: "EFBIG" });
});

it("validates trusted caps and admits empty and small files", async () => {
  const adapter = createMemoryFileSystem();
  for (const maximum of [-1, 0.5, -Infinity, NaN]) {
    expect(() => createNodeFsBridge(adapter, { readFileMaxBytes: maximum })).toThrow(TypeError);
  }
  await adapter.writeFile("/empty", new Uint8Array());
  expect(await createNodeFsBridge(adapter, { readFileMaxBytes: 0 }).readFile("/empty", "utf8")).toBe("");
  await adapter.writeFile("/small", new Uint8Array([65]));
  expect(await createNodeFsBridge(adapter, { readFileMaxBytes: 1 }).readFile("/small", "hex")).toBe("41");
});

it("accepts an explicitly unlimited trusted read cap", async () => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/f", Uint8Array.of(65));
  expect(await createNodeFsBridge(adapter, { readFileMaxBytes: Infinity }).readFile("/f", "utf8")).toBe("A");
});

it("reports native read failures at the guest-facing path operation", async () => {
  const adapter = createMemoryFileSystem();
  await adapter.mkdir("/directory");
  await adapter.writeFile("/secret", Uint8Array.of(65));
  await adapter.chmod("/secret", 0);
  await adapter.symlink("/loop", "/loop");
  const bridge = createNodeFsBridge(adapter);
  for (const [path, code] of [["/missing", "ENOENT"], ["/directory", "EISDIR"], ["/secret", "EACCES"], ["/loop", "ELOOP"]]) {
    await expect(bridge.readFile(path!)).rejects.toMatchObject({ code, syscall: "readFile", path });
  }
});

it("keeps Node cancellation semantics when the reason is an FsError", async () => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/input", Uint8Array.of(65));
  const controller = new AbortController();
  const reason = new FsError("EIO", { syscall: "caller" });
  vi.spyOn(adapter.fuse!, "read").mockImplementation(async () => {
    controller.abort(reason);
    throw reason;
  });
  await expect(createNodeFsBridge(adapter).readFile("/input", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError", code: "ABORT_ERR" });
});
