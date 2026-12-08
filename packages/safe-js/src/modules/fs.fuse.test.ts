import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import { run } from "../run.js";
import { makeFsModule } from "./fs.js";

it.each(["host", "guest"])("reads memory through the FUSE core from %s without legacy pathname reads", async caller => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/input", new TextEncoder().encode("shared bytes"));
  Object.defineProperty(adapter, "fuse", { value: adapter.fuse });
  const legacyRead = vi.spyOn(adapter, "readFile").mockRejectedValue(new Error("legacy readFile called"));
  const legacyOpen = vi.spyOn(adapter, "openReadFile").mockRejectedValue(new Error("legacy openReadFile called"));
  const fs = makeFsModule({ adapter });
  if (caller === "host") expect(await fs.readFile("/input", "utf8")).toBe("shared bytes");
  else expect(await run('import {readFile} from "fs"; return await readFile("/input", "utf8");', { modules: { fs } }))
    .toMatchObject({ ok: true, returnValue: "shared bytes" });
  expect(legacyRead).not.toHaveBeenCalled();
  expect(legacyOpen).not.toHaveBeenCalled();
});

it.each(["rename", "unlink"])("keeps the opened inode through %s and releases its references", async operation => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/input", new TextEncoder().encode("original"));
  const core = adapter.fuse;
  const read = core.read.bind(core);
  const lookup = vi.spyOn(core, "lookup");
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  vi.spyOn(core, "read").mockImplementationOnce(async (...args) => {
    if (operation === "rename") await adapter.rename("/input", "/prior");
    else await adapter.rm("/input");
    await adapter.writeFile("/input", new TextEncoder().encode("replacement"));
    return read(...args);
  });
  expect(await makeFsModule({ adapter }).readFile("/input", "utf8")).toBe("original");
  const entry = await lookup.mock.results[0]!.value;
  expect(release).toHaveBeenCalledOnce();
  expect(release.mock.calls[0]![0]).toBe(entry.ino);
  expect(forget).toHaveBeenCalledWith(entry.ino, 1);
  expect(new TextDecoder().decode(await adapter.readFile("/input"))).toBe("replacement");
});

it.each(["open", "read"] as const)("releases FUSE ownership after %s failure", async operation => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/input", new TextEncoder().encode("bytes"));
  const core = adapter.fuse;
  const lookup = vi.spyOn(core, "lookup");
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  const failure = new Error("backend failed");
  vi.spyOn(core, operation).mockRejectedValueOnce(failure);
  await expect(makeFsModule({ adapter }).readFile("/input", "utf8")).rejects.toBe(failure);
  expect(release).toHaveBeenCalledTimes(operation === "read" ? 1 : 0);
  const entry = await lookup.mock.results[0]!.value;
  expect(forget).toHaveBeenCalledWith(entry.ino, 1);
});

it("releases a cancelled FUSE read only after the admitted backend operation settles", async () => {
  const adapter = createMemoryFileSystem();
  await adapter.writeFile("/input", new TextEncoder().encode("bytes"));
  const core = adapter.fuse;
  const controller = new AbortController();
  let entered!: () => void;
  let finish!: (bytes: Uint8Array) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<Uint8Array>(resolve => { finish = resolve; });
  vi.spyOn(core, "read").mockImplementationOnce(() => { entered(); return pending; });
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  const reading = makeFsModule({ adapter, signal: controller.signal }).readFile("/input", "utf8");
  const rejected = expect(reading).rejects.toMatchObject({ name: "AbortError", code: "ABORT_ERR" });
  await started;
  controller.abort();
  await rejected;
  expect(release).not.toHaveBeenCalled();
  expect(forget).not.toHaveBeenCalled();
  finish(new TextEncoder().encode("bytes"));
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(forget).toHaveBeenCalledOnce());
});
