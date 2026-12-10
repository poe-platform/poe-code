import { expect, it, vi } from "vitest";
import { createFs, readText, readTree } from "../../../tests/helpers/config-filesystem.js";
import { readMergedDocument, readMergedDocumentReadonly } from "./store.js";

it("forwards cancellation into native config reads", async () => {
  const fs = await createFs({ "/home/test/config.json": '{"memory":{"root":"/repo"}}' });
  const controller = new AbortController();
  const reason = new Error("cancel config read");
  const release = vi.spyOn(fs, "release");
  vi.spyOn(fs, "read").mockImplementation(async (_ino, _fh, _offset, _size, options) => {
    expect(options?.signal).toBe(controller.signal);
    controller.abort(reason);
    options!.signal!.throwIfAborted();
    return new Uint8Array();
  });
  await expect(
    readMergedDocumentReadonly(fs, "/home/test/config.json", undefined, {
      signal: controller.signal
    })
  ).rejects.toBe(reason);
  expect(release).toHaveBeenCalledOnce();
});
it("stops invalid-config recovery before creating a backup after cancellation", async () => {
  const fs = await createFs({ "/home/test/config.json": "invalid config" });
  const controller = new AbortController();
  const reason = new Error("cancel recovery");
  vi.spyOn(fs, "create").mockImplementation(async (_parent, _name, options) => {
    expect(options.signal).toBe(controller.signal);
    controller.abort(reason);
    options.signal!.throwIfAborted();
    throw new Error("unreachable");
  });
  await expect(
    readMergedDocument(fs, "/home/test/config.json", undefined, { signal: controller.signal })
  ).rejects.toBe(reason);
  expect(await readText(fs, "/home/test/config.json")).toBe("invalid config");
  expect(Object.keys(await readTree(fs))).toEqual(["/home/test/config.json"]);
});
