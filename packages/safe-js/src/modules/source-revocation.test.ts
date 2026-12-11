import { mkdirFusePath, writeFuseFile, symlinkFusePath, renameFusePath } from "@poe-platform/safe-fs/core";
import {beforeEach, expect, it, onTestFinished, vi} from "vitest";
import {FsError, createMemoryFuseFileSystem} from "@poe-platform/safe-fs/core";
import {createRootedSourceResolver} from "./source-files.js";

beforeEach(() => {vi.restoreAllMocks();});

async function grant() {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/grant");
  await writeFuseFile(adapter, "/grant/dep.js", new TextEncoder().encode("export const value=1"));
  await symlinkFusePath(adapter, "dep.js", "/grant/alias.js");
  const resolver = await createRootedSourceResolver("/grant", adapter);
  onTestFinished(() => resolver.dispose());
  return {adapter, resolver};
}

it.each(["readlink", "getattr", "lookup"] as const)("does not open a source after revocation during %s", async operation => {
  const {adapter, resolver} = await grant();
  const core = adapter;
  const controller = new AbortController();
  const reason = new Error("source grant revoked");
  if (operation === "readlink") {
    const original = core.readlink.bind(core);
    vi.spyOn(core, "readlink").mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      controller.abort(reason);
      return result;
    });
  } else if (operation === "lookup") {
    const original = core.lookup.bind(core);
    vi.spyOn(core, "lookup").mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      controller.abort(reason);
      return result;
    });
  } else {
    const original = core.getattr.bind(core);
    vi.spyOn(core, "getattr").mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      controller.abort(reason);
      return result;
    });
  }
  const open = vi.spyOn(core, "open");
  const read = vi.spyOn(core, "read");
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  await expect(resolver(operation === "readlink" ? "./alias.js" : "./dep.js", "/grant/entry.js", {signal: controller.signal})).rejects.toBe(reason);
  await resolver.dispose();
  expect(open).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
  expect(forget).toHaveBeenCalledTimes(operation === "lookup" || operation === "readlink" ? 2 : 1);
});

it.each(["open", "getattr"] as const)("releases the acquired handle without reading after revocation during %s", async operation => {
  const {adapter, resolver} = await grant();
  const core = adapter;
  const controller = new AbortController();
  const reason = new Error("source grant revoked");
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  const read = vi.spyOn(core, "read");
  const getattr = core.getattr.bind(core);
  const stat = vi.spyOn(core, "getattr").mockImplementation(async (...args) => {
    const result = await getattr(...args);
    if (operation === "getattr" && args[1] !== undefined) controller.abort(reason);
    return result;
  });
  const open = core.open.bind(core);
  vi.spyOn(core, "open").mockImplementationOnce(async (...args) => {
    const handle = await open(...args);
    if (operation === "open") controller.abort(reason);
    return handle;
  });
  await expect(resolver("./dep.js", "/grant/entry.js", {signal: controller.signal})).rejects.toBe(reason);
  await resolver.dispose();
  expect(read).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(forget).toHaveBeenCalledTimes(2);
  if (operation === "open") expect(stat.mock.calls.every(([, handle]) => handle === undefined)).toBe(true);
});

it.each(["readlink", "getattr", "lookup", "open"] as const)("preserves revocation when pending %s fails with a missing-file error", async operation => {
  const {adapter, resolver} = await grant();
  const controller = new AbortController();
  const reason = new Error("grant revoked while filesystem work was pending");
  const fail = async () => {
    controller.abort(reason);
    throw new FsError("ENOENT");
  };
  vi.spyOn(adapter, operation).mockImplementationOnce(fail);
  const release = vi.spyOn(adapter, "release");
  const forget = vi.spyOn(adapter, "forget");
  await expect(resolver(operation === "readlink" ? "./alias.js" : "./dep.js", "/grant/entry.js", {signal: controller.signal})).rejects.toBe(reason);
  await resolver.dispose();
  expect(release).not.toHaveBeenCalled();
  expect(forget).toHaveBeenCalledTimes(operation === "open" || operation === "readlink" ? 2 : 1);
});

it("preserves revocation when the opened source is renamed", async () => {
  const {adapter, resolver} = await grant();
  const controller = new AbortController();
  const reason = new Error("source grant revoked");
  const release = vi.spyOn(adapter, "release");
  const forget = vi.spyOn(adapter, "forget");
  const read = vi.spyOn(adapter, "read");
  const getattr = adapter.getattr.bind(adapter);
  vi.spyOn(adapter, "getattr").mockImplementation(async (...args) => {
    const result = await getattr(...args);
    if (args[1] !== undefined) {
      await renameFusePath(adapter, "/grant/dep.js", "/grant/prior.js");
      forget.mockClear();
      controller.abort(reason);
    }
    return result;
  });
  await expect(resolver("./dep.js", "/grant/entry.js", {signal: controller.signal})).rejects.toBe(reason);
  await resolver.dispose();
  expect(read).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(forget).toHaveBeenCalledTimes(2);
});
