import {beforeEach, expect, it, onTestFinished, vi} from "vitest";
import {FsError, MemoryFileSystem} from "@poe-code/safe-fs/core";
import {createRootedSourceResolver} from "./source-files.js";

beforeEach(() => {vi.restoreAllMocks();});

async function grant() {
  const adapter = new MemoryFileSystem();
  await adapter.mkdir("/grant");
  await adapter.writeFile("/grant/dep.js", new TextEncoder().encode("export const value=1"));
  await adapter.symlink("dep.js", "/grant/alias.js");
  const resolver = await createRootedSourceResolver("/grant", adapter);
  onTestFinished(() => resolver.dispose());
  return {adapter, resolver};
}

it.each(["readlink", "getattr", "lookup"] as const)("does not open a source after revocation during %s", async operation => {
  const {adapter, resolver} = await grant();
  const core = adapter.fuse!;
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
  const core = adapter.fuse!;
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
  vi.spyOn(adapter.fuse!, operation).mockImplementationOnce(fail);
  const release = vi.spyOn(adapter.fuse!, "release");
  const forget = vi.spyOn(adapter.fuse!, "forget");
  await expect(resolver(operation === "readlink" ? "./alias.js" : "./dep.js", "/grant/entry.js", {signal: controller.signal})).rejects.toBe(reason);
  await resolver.dispose();
  expect(release).not.toHaveBeenCalled();
  expect(forget).toHaveBeenCalledTimes(operation === "open" || operation === "readlink" ? 2 : 1);
});

it("preserves revocation when the opened source is renamed", async () => {
  const {adapter, resolver} = await grant();
  const controller = new AbortController();
  const reason = new Error("source grant revoked");
  const release = vi.spyOn(adapter.fuse!, "release");
  const forget = vi.spyOn(adapter.fuse!, "forget");
  const read = vi.spyOn(adapter.fuse!, "read");
  const getattr = adapter.fuse!.getattr.bind(adapter.fuse!);
  vi.spyOn(adapter.fuse!, "getattr").mockImplementation(async (...args) => {
    const result = await getattr(...args);
    if (args[1] !== undefined) {
      await adapter.rename("/grant/dep.js", "/grant/prior.js");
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
